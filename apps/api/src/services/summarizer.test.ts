import { describe, expect, it, vi } from "vitest";
import type { Turn } from "../context/turns.js";
import {
  buildSummaryInput,
  createSummarizer,
  formatTurns,
  isAcceptableSummary,
  normalizeSummaryText,
  summaryRejection,
  SUMMARY_HEADINGS,
} from "./summarizer.js";

const VALID = `${SUMMARY_HEADINGS[0]}\nThe user asked about the API.`;

function turn(
  rows: Array<{ seq: number; role: "user" | "assistant"; content: string }>,
): Turn {
  return {
    startSeq: rows[0]!.seq,
    endSeq: rows[rows.length - 1]!.seq,
    rows,
    tokens: 0,
  };
}

describe("formatTurns", () => {
  it("labels users and merges assistant parts", () => {
    expect(
      formatTurns([
        turn([
          { seq: 1, role: "user", content: "Question" },
          { seq: 2, role: "assistant", content: "Narration." },
          { seq: 3, role: "assistant", content: "Answer." },
        ]),
      ]),
    ).toBe("User: Question\nAssistant: Narration.\nAnswer.");
  });

  it("clips an oversized message with a marker", () => {
    const formatted = formatTurns([
      turn([{ seq: 1, role: "user", content: "x".repeat(9_000) }]),
    ]);

    expect(formatted).toContain("[…truncated]");
    expect(formatted.length).toBeLessThan(8_100);
  });
});

describe("buildSummaryInput", () => {
  it("uses (none) when there is no previous summary", () => {
    const input = buildSummaryInput(null, []);
    expect(input).toContain("<existing_summary>\n(none)\n</existing_summary>");
    expect(input).toContain("<turns_to_fold>\n\n</turns_to_fold>");
  });

  it("includes the previous summary", () => {
    expect(buildSummaryInput("previous", [])).toContain(
      "<existing_summary>\nprevious\n</existing_summary>",
    );
  });

  it("adds the length retry line at the end", () => {
    const input = buildSummaryInput(null, [], true);
    expect(
      input.endsWith(
        "The previous attempt was too long. Write at most 250 words.",
      ),
    ).toBe(true);
  });
});

describe("normalizeSummaryText", () => {
  it("removes fences and summary tags", () => {
    expect(
      normalizeSummaryText(
        "```md\n<earlier_conversation_summary>kept</earlier_conversation_summary>\n```",
      ),
    ).toBe("kept");
  });
});

describe("isAcceptableSummary", () => {
  const options = { summaryMaxChars: 4_000 };

  it("accepts a normal stop with a heading", () => {
    expect(
      isAcceptableSummary(
        { text: VALID, finishReason: "stop" },
        options,
      ),
    ).toBe(true);
  });

  for (const finishReason of ["length", "content_filter", "refusal", null] as const) {
    it(`rejects finish reason ${finishReason ?? "missing"}`, () => {
      expect(
        isAcceptableSummary({ text: VALID, finishReason }, options),
      ).toBe(false);
    });
  }

  it("rejects empty text or a missing heading", () => {
    expect(
      isAcceptableSummary({ text: "   ", finishReason: "stop" }, options),
    ).toBe(false);
    expect(
      isAcceptableSummary(
        { text: "A summary without headings.", finishReason: "stop" },
        options,
      ),
    ).toBe(false);
  });

  it("rejects text over the character limit", () => {
    expect(
      isAcceptableSummary(
        { text: `${VALID}\n${"x".repeat(4_000)}`, finishReason: "stop" },
        options,
      ),
    ).toBe(false);
  });

  it("classifies length separately from the other rules", () => {
    expect(
      summaryRejection(
        { text: `${VALID}\n${"x".repeat(4_000)}`, finishReason: "stop" },
        options,
      ),
    ).toBe("length");
    expect(
      summaryRejection({ text: VALID, finishReason: "stop" }, options),
    ).toBeNull();
    expect(
      summaryRejection({ text: VALID, finishReason: "refusal" }, options),
    ).toBe("finish");
    expect(
      summaryRejection({ text: "no headings", finishReason: "stop" }, options),
    ).toBe("heading");
  });
});

describe("createSummarizer", () => {
  it("sends the prompt and folded turns with the configured limits", async () => {
    const completeFn = vi.fn(async () => ({
      text: VALID,
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 5 },
    }));
    const summarizer = createSummarizer({
      systemPrompt: "Summarize.",
      completeFn,
      maxOutputTokens: 2_000,
    });

    const result = await summarizer.summarize({
      previousSummary: "old",
      turns: [
        turn([{ seq: 1, role: "user", content: "Question" }]),
      ],
    });

    expect(completeFn).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          { role: "system", content: "Summarize." },
          {
            role: "user",
            content: expect.stringContaining("<existing_summary>\nold\n"),
          },
        ],
        maxOutputTokens: 2_000,
        temperature: 0.2,
      }),
    );
    expect(result).toEqual({
      text: VALID,
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 5 },
    });
  });

  it("aborts after the timeout", async () => {
    const summarizer = createSummarizer({
      systemPrompt: "Summarize.",
      timeoutMs: 5,
      maxOutputTokens: 100,
      completeFn: ({ signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });

    await expect(
      summarizer.summarize({ previousSummary: null, turns: [] }),
    ).rejects.toThrow("aborted");
  });

  it("adds the retry instruction when asked", async () => {
    const completeFn = vi.fn(
      async (_input: { messages: Array<{ role: string; content: string }> }) => ({
        text: VALID,
        finishReason: "stop",
      }),
    );
    const summarizer = createSummarizer({
      systemPrompt: "Summarize.",
      completeFn,
      maxOutputTokens: 2_000,
    });

    await summarizer.summarize(
      { previousSummary: null, turns: [] },
      { retryLength: true },
    );

    const input = completeFn.mock.calls[0]?.[0];
    expect(input?.messages[1]?.content).toContain(
      "The previous attempt was too long. Write at most 250 words.",
    );
  });
});
