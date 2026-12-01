import { describe, expect, it } from "vitest";
import { OTHER_ANSWER_RESULT } from "@portfolio/shared";
import { findOpenQuestion, readVisitorInput } from "./question.js";
import type { ContextRow } from "./turns.js";

const ASK = {
  id: "q1",
  name: "ask_user",
  arguments: JSON.stringify({
    question: "Which project?",
    options: ["Portfolio", "Tooling"],
  }),
};
const SEARCH = { id: "s1", name: "search_content", arguments: "{}" };

const user = (seq: number, content = "hello"): ContextRow => ({
  seq,
  role: "user",
  content,
});
const result = (seq: number, id: string, name: string): ContextRow => ({
  seq,
  role: "tool",
  content: "result",
  toolCallId: id,
  toolName: name,
});

describe("findOpenQuestion", () => {
  it("finds a question at the end of the history with its options", () => {
    expect(
      findOpenQuestion([
        user(1),
        { seq: 2, role: "assistant", content: "", toolCalls: [ASK] },
      ]),
    ).toEqual({ toolCallId: "q1", options: ["Portfolio", "Tooling"] });
  });

  it("looks past the results of calls made beside the question", () => {
    expect(
      findOpenQuestion([
        user(1),
        { seq: 2, role: "assistant", content: "", toolCalls: [SEARCH, ASK] },
        result(3, "s1", "search_content"),
      ]),
    ).toMatchObject({ toolCallId: "q1" });
  });

  it("finds nothing once the question has an answer", () => {
    expect(
      findOpenQuestion([
        user(1),
        { seq: 2, role: "assistant", content: "", toolCalls: [ASK] },
        result(3, "q1", "ask_user"),
      ]),
    ).toBeNull();
  });

  it("finds nothing when the conversation moved on or never asked", () => {
    expect(findOpenQuestion([])).toBeNull();
    expect(
      findOpenQuestion([user(1), { seq: 2, role: "assistant", content: "answer" }]),
    ).toBeNull();
    expect(
      findOpenQuestion([
        { seq: 1, role: "assistant", content: "", toolCalls: [ASK] },
        user(2),
      ]),
    ).toBeNull();
    expect(
      findOpenQuestion([
        user(1),
        { seq: 2, role: "assistant", content: "", toolCalls: [SEARCH] },
      ]),
    ).toBeNull();
  });

  it("treats unreadable options as none", () => {
    expect(
      findOpenQuestion([
        { seq: 1, role: "assistant", content: "", toolCalls: [{ ...ASK, arguments: "{" }] },
      ]),
    ).toEqual({ toolCallId: "q1", options: [] });
  });
});

describe("readVisitorInput", () => {
  const open = { toolCallId: "q1", options: ["Portfolio", "Tooling"] };
  const read = (message: string, hasAttachments = false, question = open) =>
    readVisitorInput({
      open: question,
      message,
      storedMessage: hasAttachments ? `${message} [files]` : message,
      hasAttachments,
    });

  it("is an ordinary message when no question is waiting", () => {
    expect(
      readVisitorInput({
        open: null,
        message: "B",
        storedMessage: "B",
        hasAttachments: false,
      }),
    ).toEqual({
      kind: "message",
      rows: [{ role: "user", content: "B" }],
      answer: null,
      message: "B",
    });
  });

  it("stores a picked option as the result of the question and nothing else", () => {
    const answer = {
      role: "tool",
      toolCallId: "q1",
      name: "ask_user",
      content: "Tooling",
    };

    for (const reply of ["Tooling", "tooling", "B", "b."]) {
      expect(read(reply)).toEqual({
        kind: "option",
        rows: [answer],
        answer,
        message: null,
      });
    }
  });

  it("closes the question and keeps a reply in the visitor's own words as a message", () => {
    const note = {
      role: "tool",
      toolCallId: "q1",
      name: "ask_user",
      content: OTHER_ANSWER_RESULT,
    };

    expect(read("Show me his CV instead")).toEqual({
      kind: "other",
      rows: [note, { role: "user", content: "Show me his CV instead" }],
      answer: note,
      message: "Show me his CV instead",
    });
  });

  it("keeps a reply with attachments as a message even when it names an option", () => {
    const input = read("Tooling", true);

    expect(input.kind).toBe("other");
    expect(input.rows[1]).toEqual({ role: "user", content: "Tooling [files]" });
    expect(input.message).toBe("Tooling");
  });
});
