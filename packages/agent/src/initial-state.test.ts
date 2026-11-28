import { describe, expect, it } from "vitest";
import { createInitialState, stripSummaryTags } from "./loop.js";
import type { AgentMessage } from "./types.js";

const SUMMARY = "The user asked about the API project.\nThe assistant answered.";

function firstUser(messages: AgentMessage[]): AgentMessage & { role: "user" } {
  const message = messages.find((entry) => entry.role === "user");
  if (!message || message.role !== "user") {
    throw new Error("expected a user message");
  }
  return message;
}

describe("createInitialState summary block", () => {
  it("puts the block on the first user message of the history", () => {
    const state = createInitialState(
      "And the database?",
      [
        { role: "user", content: "What did he build?" },
        { role: "assistant", content: "A portfolio API." },
      ],
      [],
      SUMMARY,
    );

    expect(state.messages[0]).toEqual({
      role: "user",
      content: `<earlier_conversation_summary>\n${SUMMARY}\n</earlier_conversation_summary>\n\nWhat did he build?`,
    });
    expect(state.messages[1]).toEqual({
      role: "assistant",
      content: "A portfolio API.",
    });
    expect(state.messages[2]).toEqual({
      role: "user",
      content: "And the database?",
    });
  });

  it("gives the block its own user message when history starts with an assistant row", () => {
    const state = createInitialState(
      "Continue?",
      [{ role: "assistant", content: "A stored answer." }],
      [],
      SUMMARY,
    );

    expect(state.messages[0]).toEqual({
      role: "user",
      content: `<earlier_conversation_summary>\n${SUMMARY}\n</earlier_conversation_summary>`,
    });
    expect(state.messages[1]).toEqual({
      role: "assistant",
      content: "A stored answer.",
    });
  });

  it("puts the block on the new question when there is no history", () => {
    const state = createInitialState("First question?", [], [], SUMMARY);

    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toEqual({
      role: "user",
      content: `<earlier_conversation_summary>\n${SUMMARY}\n</earlier_conversation_summary>\n\nFirst question?`,
    });
  });

  it("adds the block to the text part of a multimodal message", () => {
    const state = createInitialState(
      "What is in this image?",
      [],
      [{ name: "shot.png", mimeType: "image/png", data: "aGVsbG8=" }],
      SUMMARY,
    );

    const first = firstUser(state.messages);
    expect(Array.isArray(first.content)).toBe(true);
    const parts = first.content as Array<{ type: string; text?: string }>;
    expect(parts[0]?.type).toBe("text");
    expect(parts[0]?.text).toBe(
      `<earlier_conversation_summary>\n${SUMMARY}\n</earlier_conversation_summary>\n\nWhat is in this image?\n\n[Attached image: shot.png]`,
    );
    expect(parts.some((part) => part.type === "image_url")).toBe(true);
  });

  it("strips summary tags from the summary itself", () => {
    const state = createInitialState(
      "Next?",
      [],
      [],
      "<EARLIER_CONVERSATION_SUMMARY>kept</earlier_conversation_summary>",
    );

    expect(state.messages[0]).toEqual({
      role: "user",
      content: `<earlier_conversation_summary>\nkept\n</earlier_conversation_summary>\n\nNext?`,
    });
  });

  it("leaves the request identical when there is no summary", () => {
    const state = createInitialState(
      "Question?",
      [
        { role: "user", content: "Earlier" },
        { role: "assistant", content: "Answer" },
      ],
      [],
      null,
    );

    expect(state.messages).toEqual([
      { role: "user", content: "Earlier" },
      { role: "assistant", content: "Answer" },
      { role: "user", content: "Question?" },
    ]);
  });
});

describe("stripSummaryTags", () => {
  it("removes opening and closing tags case-insensitively", () => {
    expect(
      stripSummaryTags(
        "a<earlier_conversation_summary>b</EARLIER_CONVERSATION_SUMMARY>c",
      ),
    ).toBe("abc");
  });
});
