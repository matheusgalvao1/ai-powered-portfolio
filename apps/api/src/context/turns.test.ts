import { describe, expect, it } from "vitest";
import { estimateTokens } from "./estimate.js";
import { groupTurns, type ContextRow } from "./turns.js";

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
});
