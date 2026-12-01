import { describe, expect, it } from "vitest";
import { OTHER_ANSWER_RESULT, type ConversationMessage } from "@portfolio/shared";
import { repairHistory } from "./repair.js";

const call = (id: string, name = "search_content") => ({
  id,
  name,
  arguments: "{}",
});

const result = (id: string, name = "search_content"): ConversationMessage => ({
  role: "tool",
  toolCallId: id,
  name,
  content: `result ${id}`,
});

describe("repairHistory", () => {
  it("leaves a well-formed history untouched", () => {
    const history: ConversationMessage[] = [
      { role: "user", content: "question" },
      { role: "assistant", content: "Checking.", toolCalls: [call("a"), call("b")] },
      result("a"),
      result("b"),
      { role: "assistant", content: "answer" },
    ];

    expect(repairHistory(history)).toEqual({ messages: history, removed: 0 });
  });

  it("drops a result that has no call before it", () => {
    const repaired = repairHistory([
      result("lost"),
      { role: "user", content: "question" },
      result("also-lost"),
      { role: "assistant", content: "answer" },
    ]);

    expect(repaired.messages).toEqual([
      { role: "user", content: "question" },
      { role: "assistant", content: "answer" },
    ]);
    expect(repaired.removed).toBe(2);
  });

  it("removes a call that never got a result and keeps the answered ones", () => {
    const repaired = repairHistory([
      { role: "user", content: "question" },
      { role: "assistant", content: "", toolCalls: [call("a"), call("b")] },
      result("a"),
      { role: "user", content: "next" },
    ]);

    expect(repaired.messages).toEqual([
      { role: "user", content: "question" },
      { role: "assistant", content: "", toolCalls: [call("a")] },
      result("a"),
      { role: "user", content: "next" },
    ]);
    expect(repaired.removed).toBe(1);
  });

  it("keeps the text of an assistant row whose calls were all unanswered", () => {
    const repaired = repairHistory([
      { role: "user", content: "question" },
      { role: "assistant", content: "Let me look.", toolCalls: [call("a")] },
    ]);

    expect(repaired.messages).toEqual([
      { role: "user", content: "question" },
      { role: "assistant", content: "Let me look." },
    ]);
  });

  it("drops an assistant row left with no text and no calls", () => {
    const repaired = repairHistory([
      { role: "user", content: "question" },
      { role: "assistant", content: "", toolCalls: [call("a")] },
      { role: "assistant", content: "  " },
      { role: "user", content: "next" },
    ]);

    expect(repaired.messages).toEqual([
      { role: "user", content: "question" },
      { role: "user", content: "next" },
    ]);
  });

  it("keeps one result per call and puts results in call order", () => {
    const repaired = repairHistory([
      { role: "assistant", content: "", toolCalls: [call("a"), call("b")] },
      result("b"),
      result("a"),
      result("a"),
      result("other"),
    ]);

    expect(repaired.messages).toEqual([
      { role: "assistant", content: "", toolCalls: [call("a"), call("b")] },
      result("a"),
      result("b"),
    ]);
    expect(repaired.removed).toBe(2);
  });

  it("does not pair a result with a call from an earlier assistant row", () => {
    const repaired = repairHistory([
      { role: "assistant", content: "", toolCalls: [call("a")] },
      result("a"),
      { role: "assistant", content: "answer" },
      result("a"),
    ]);

    expect(repaired.messages).toEqual([
      { role: "assistant", content: "", toolCalls: [call("a")] },
      result("a"),
      { role: "assistant", content: "answer" },
    ]);
  });

  it("turns the answer to a question that was cut away into a user message", () => {
    const repaired = repairHistory([
      { role: "tool", toolCallId: "q1", name: "ask_user", content: "Tooling" },
      { role: "assistant", content: "Here is the tooling work." },
    ]);

    expect(repaired).toEqual({
      messages: [
        { role: "user", content: "Tooling" },
        { role: "assistant", content: "Here is the tooling work." },
      ],
      removed: 0,
    });
  });

  it("drops the own-words note when its question was cut away", () => {
    const repaired = repairHistory([
      { role: "tool", toolCallId: "q1", name: "ask_user", content: OTHER_ANSWER_RESULT },
      { role: "user", content: "Actually, show me his CV" },
      { role: "assistant", content: "Sure." },
    ]);

    expect(repaired).toEqual({
      messages: [
        { role: "user", content: "Actually, show me his CV" },
        { role: "assistant", content: "Sure." },
      ],
      removed: 0,
    });
  });

  it("keeps a question together with its answer and the calls beside it", () => {
    const history: ConversationMessage[] = [
      { role: "user", content: "question" },
      {
        role: "assistant",
        content: "One question.",
        toolCalls: [call("a"), call("q1", "ask_user")],
      },
      result("a"),
      { role: "tool", toolCallId: "q1", name: "ask_user", content: "Tooling" },
      { role: "assistant", content: "answer" },
    ];

    expect(repairHistory(history)).toEqual({ messages: history, removed: 0 });
  });

  it("removes a question nobody answered once the conversation moved on", () => {
    const repaired = repairHistory([
      { role: "user", content: "question" },
      { role: "assistant", content: "", toolCalls: [call("q1", "ask_user")] },
      { role: "user", content: "something else" },
    ]);

    expect(repaired.messages).toEqual([
      { role: "user", content: "question" },
      { role: "user", content: "something else" },
    ]);
  });
});
