import type { CompleteResult } from "@portfolio/agent";
import type { StepUsage } from "@portfolio/agent";
import { normalizeStopReason, stripSummaryTags } from "@portfolio/agent";
import { OTHER_ANSWER_RESULT, type StoredToolCall } from "@portfolio/shared";
import { ASK_USER_TOOL_NAME } from "@portfolio/tools";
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

// Tool lines stay short on purpose. A lookup's arguments say what was
// searched or read; its result is left out unless it is small, because the
// assistant's answer already records what was found and a summary is about
// the conversation, not a copy of the knowledge base.
const TOOL_ARGUMENTS_CLIP_CHARS = 200;
const TOOL_RESULT_INLINE_CHARS = 300;

function clipInline(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}

// A question is the assistant speaking and its answer is the visitor
// speaking, so both are written as dialogue instead of as tool lines.
function questionLine(call: StoredToolCall): string | null {
  try {
    const input = JSON.parse(call.arguments) as {
      question?: unknown;
      options?: unknown;
    };
    if (typeof input.question !== "string" || !Array.isArray(input.options)) {
      return null;
    }
    const options = input.options.filter(
      (option): option is string => typeof option === "string",
    );
    return `Assistant asked: ${clipInline(input.question, 400)} (options: ${options.join(" | ")})`;
  } catch {
    return null;
  }
}

function toolCallLine(call: StoredToolCall): string {
  const question =
    call.name === ASK_USER_TOOL_NAME ? questionLine(call) : null;
  return (
    question ??
    `[Tool call: ${call.name} ${clipInline(call.arguments, TOOL_ARGUMENTS_CLIP_CHARS)}]`
  );
}

// Assistant parts of one turn are merged into one block; each stored message
// is clipped. Users and assistants are labelled so the summary can always
// attribute what was said. Tool calls and small results appear as bracketed
// lines in the order they happened.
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
        if (row.content.trim().length > 0) {
          assistant.push(row.content);
        }
        if (row.toolCalls && row.toolCalls.length > 0) {
          flushAssistant();
          for (const call of row.toolCalls) {
            lines.push(toolCallLine(call));
          }
        }
      } else if (row.role === "tool") {
        flushAssistant();
        if (row.toolName === ASK_USER_TOOL_NAME) {
          // The note that the visitor answered in their own words adds
          // nothing: their message is the next line.
          if (row.content !== OTHER_ANSWER_RESULT) {
            lines.push(`User chose: ${clip(row.content)}`);
          }
        } else if (row.content.length <= TOOL_RESULT_INLINE_CHARS) {
          lines.push(
            `[Tool result: ${row.toolName ?? "tool"} ${clipInline(row.content, TOOL_RESULT_INLINE_CHARS)}]`,
          );
        }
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
