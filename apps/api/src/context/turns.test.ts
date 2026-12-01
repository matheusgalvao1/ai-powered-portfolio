import { describe, expect, it } from "vitest";
import { estimateTokens } from "./estimate.js";
import { estimateRowTokens, groupTurns, type ContextRow } from "./turns.js";

function row(
  seq: number,
  role: "user" | "assistant",
  content: string,
): ContextRow {
  return { seq, role, content };
}

describe("groupTurns", () => {
  it("attaches assistant parts to the user turn before them", () => {
    const turns = groupTurns([
      row(1, "user", "question"),
      row(2, "assistant", "narration"),
      row(3, "assistant", "answer"),
    ]);

    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ startSeq: 1, endSeq: 3 });
    expect(turns[0]?.rows.map((entry) => entry.content)).toEqual([
      "question",
      "narration",
      "answer",
    ]);
  });

  it("gives leading assistant rows their own turn", () => {
    const turns = groupTurns([
      row(1, "assistant", "answer without a question"),
      row(2, "user", "next"),
    ]);

    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ startSeq: 1, endSeq: 1 });
  });

  it("keeps consecutive user rows as separate turns", () => {
    const turns = groupTurns([
      row(1, "user", "failed question"),
      row(2, "user", "next question"),
      row(3, "assistant", "answer"),
    ]);

    expect(turns).toHaveLength(2);
    expect(turns[0]?.startSeq).toBe(1);
    expect(turns[1]).toMatchObject({ startSeq: 2, endSeq: 3 });
  });

  it("sums the estimated tokens of its rows", () => {
    const turns = groupTurns([
      row(1, "user", "abcd"),
      row(2, "assistant", "efgh"),
    ]);

    expect(turns[0]?.tokens).toBe(estimateTokens("abcd") + estimateTokens("efgh"));
  });

  it("keeps a tool call and its result in the turn that made them", () => {
    const turns = groupTurns([
      row(1, "user", "question"),
      {
        seq: 2,
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c1", name: "read_content", arguments: "{}" }],
      },
      { seq: 3, role: "tool", content: "result", toolCallId: "c1", toolName: "read_content" },
      row(4, "assistant", "answer"),
      row(5, "user", "next"),
    ]);

    expect(turns.map((turn) => [turn.startSeq, turn.endSeq])).toEqual([
      [1, 4],
      [5, 5],
    ]);
  });

  it("counts the tool calls of an assistant row", () => {
    const toolCalls = [
      { id: "c1", name: "search_content", arguments: '{"query":"x"}' },
    ];

    expect(
      estimateRowTokens({ seq: 1, role: "assistant", content: "", toolCalls }),
    ).toBe(estimateTokens(JSON.stringify(toolCalls)));
    expect(
      estimateRowTokens({ seq: 1, role: "assistant", content: "" }),
    ).toBe(estimateTokens(""));
  });

  const question = (seq: number, id: string): ContextRow => ({
    seq,
    role: "assistant",
    content: "",
    toolCalls: [{ id, name: "ask_user", arguments: "{}" }],
  });
  const answer = (seq: number, id: string, content: string): ContextRow => ({
    seq,
    role: "tool",
    content,
    toolCallId: id,
    toolName: "ask_user",
  });

  it("starts a turn where the visitor answers a question", () => {
    const turns = groupTurns([
      row(1, "user", "Hi"),
      question(2, "q1"),
      answer(3, "q1", "Projects"),
      row(4, "assistant", "Here they are."),
      question(5, "q2"),
      answer(6, "q2", "Tooling"),
      row(7, "assistant", "Tooling it is."),
    ]);

    expect(turns.map((turn) => [turn.startSeq, turn.endSeq])).toEqual([
      [1, 2],
      [3, 5],
      [6, 7],
    ]);
  });

  it("keeps a reply in the visitor's own words as one turn", () => {
    const turns = groupTurns([
      row(1, "user", "Hi"),
      question(2, "q1"),
      answer(3, "q1", "own words"),
      row(4, "user", "Show me his CV"),
      row(5, "assistant", "Sure."),
      row(6, "user", "Thanks"),
    ]);

    expect(turns.map((turn) => [turn.startSeq, turn.endSeq])).toEqual([
      [1, 2],
      [3, 5],
      [6, 6],
    ]);
  });
});
