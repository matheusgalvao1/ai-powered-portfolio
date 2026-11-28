import type { CompleteResult } from "@portfolio/agent";
import type { StepUsage } from "@portfolio/agent";
import { normalizeStopReason, stripSummaryTags } from "@portfolio/agent";
import type { Turn } from "../context/turns.js";

// One message of the summarizer input may not carry more than this. A single
// oversized turn must not produce an unbounded request.
const MESSAGE_CLIP_CHARS = 8_000;

export type SummarizerResult = {
  text: string;
  finishReason: string | null;
  usage?: StepUsage | undefined;
};

export type Summarizer = {
  summarize(
    input: {
      previousSummary: string | null;
      turns: readonly Turn[];
    },
    options?: { retryLength?: boolean },
  ): Promise<SummarizerResult>;
};

export type SummaryCompletion = (input: {
  messages: Array<{ role: "system" | "user"; content: string }>;
  maxOutputTokens: number;
  temperature: number;
  signal: AbortSignal;
}) => Promise<CompleteResult>;

export const SUMMARY_HEADINGS = [
  "## Who the user is and what they want",
  "## What was discussed",
  "## Preferences",
  "## Open questions",
] as const;

function clip(text: string): string {
  if (text.length <= MESSAGE_CLIP_CHARS) {
    return text;
  }
  return `${text.slice(0, MESSAGE_CLIP_CHARS)}\n[…truncated]`;
}

// Assistant parts of one turn are merged into one block; each stored message
// is clipped. Users and assistants are labelled so the summary can always
// attribute what was said.
export function formatTurns(turns: readonly Turn[]): string {
  const lines: string[] = [];

  for (const turn of turns) {
    let assistant: string[] = [];

    const flushAssistant = () => {
      if (assistant.length > 0) {
        lines.push(`Assistant: ${clip(assistant.join("\n"))}`);
        assistant = [];
      }
    };

    for (const row of turn.rows) {
      if (row.role === "assistant") {
        assistant.push(row.content);
      } else {
        flushAssistant();
        lines.push(`User: ${clip(row.content)}`);
      }
    }
    flushAssistant();
  }

  return lines.join("\n");
}

export function buildSummaryInput(
  previousSummary: string | null,
  turns: readonly Turn[],
  retryLength = false,
): string {
  return [
    "<existing_summary>",
    previousSummary?.trim() || "(none)",
    "</existing_summary>",
    "",
    "<turns_to_fold>",
    formatTurns(turns),
    "</turns_to_fold>",
    ...(retryLength
      ? [
          "",
          "The previous attempt was too long. Write at most 250 words.",
        ]
      : []),
  ].join("\n");
}

// Removes fences and summary tags, then trims. Applied before saving and
// before rendering, so a visitor cannot close the block early.
export function normalizeSummaryText(text: string): string {
  const withoutFences = text
    .replace(/```[^\n]*\n?/g, "")
    .replace(/```/g, "");
  return stripSummaryTags(withoutFences).trim();
}

export type SummaryRejection = "finish" | "empty" | "heading" | "length";

// Which acceptance rule failed, if any. Length is separate so one too-long
// summary can be retried instead of counting as a failure.
export function summaryRejection(
  result: SummarizerResult,
  options: { summaryMaxChars: number },
): SummaryRejection | null {
  if (normalizeStopReason(result.finishReason) !== "stop") {
    return "finish";
  }

  const text = normalizeSummaryText(result.text);
  if (text.length === 0) {
    return "empty";
  }
  if (!SUMMARY_HEADINGS.some((heading) => text.includes(heading))) {
    return "heading";
  }
  if (text.length > options.summaryMaxChars) {
    return "length";
  }
  return null;
}

export function isAcceptableSummary(
  result: SummarizerResult,
  options: { summaryMaxChars: number },
): boolean {
  return summaryRejection(result, options) === null;
}

export function createSummarizer({
  systemPrompt,
  completeFn,
  maxOutputTokens,
  temperature = 0.2,
  timeoutMs = 30_000,
}: {
  systemPrompt: string;
  completeFn: SummaryCompletion;
  maxOutputTokens: number;
  temperature?: number;
  timeoutMs?: number;
}): Summarizer {
  return {
    async summarize({ previousSummary, turns }, options = {}) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const result = await completeFn({
          messages: [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: buildSummaryInput(
                previousSummary,
                turns,
                options.retryLength === true,
              ),
            },
          ],
          maxOutputTokens,
          temperature,
          signal: controller.signal,
        });

        return {
          text: result.text,
          finishReason: result.finishReason,
          usage: result.usage,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
