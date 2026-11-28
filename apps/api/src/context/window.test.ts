import { describe, expect, it } from "vitest";
import { buildWindow } from "./window.js";
import type { ContextRow } from "./turns.js";

// 10 estimated tokens per row: 21 characters round to 6 tokens plus 4
// framing. A user + assistant turn is therefore 20 tokens.
function text(tokens: number): string {
  return "x".repeat(Math.ceil((tokens - 4) * 3.5));
}

function turn(seq: number, tokens = 10): ContextRow[] {
  return [
    { seq, role: "user", content: text(tokens) },
    { seq: seq + 1, role: "assistant", content: text(tokens) },
  ];
}

function rowsFor(turnCount: number, tokens = 10): ContextRow[] {
  const rows: ContextRow[] = [];
  for (let index = 0; index < turnCount; index += 1) {
    rows.push(...turn(index * 2 + 1, tokens));
  }
  return rows;
}

describe("buildWindow", () => {
  it("returns everything when it fits", () => {
    const rows = rowsFor(3);
    const window = buildWindow(rows, null, 1_000);

    expect(window.messages).toHaveLength(6);
    expect(window.trimmedTurns).toBe(0);
    expect(window.estimatedTokens).toBe(60);
  });

  it("drops the oldest whole turns until the rest fits", () => {
    const rows = rowsFor(5);
    // 5 turns of 20 tokens; keep the newest three.
    const window = buildWindow(rows, null, 60);

    expect(window.messages).toHaveLength(6);
    expect(window.trimmedTurns).toBe(2);
    expect(window.messages[0]).toEqual({ role: "user", content: text(10) });
  });

  it("never starts the window on an assistant row", () => {
    const rows = rowsFor(4);
    const window = buildWindow(rows, null, 70);

    expect(window.messages[0]?.role).toBe("user");
  });

  it("always keeps the newest turn whole", () => {
    const rows = rowsFor(2, 100);
    const window = buildWindow(rows, null, 10);

    expect(window.messages).toHaveLength(2);
    expect(window.trimmedTurns).toBe(1);
    expect(window.estimatedTokens).toBe(200);
  });

  it("counts the summary against the cap", () => {
    const rows = rowsFor(2);
    const window = buildWindow(rows, text(50), 60);

    // Two turns (40) plus a ~50-token summary, capped at 60. Only one turn
    // can be dropped because the newest turn is always kept.
    expect(window.messages).toHaveLength(2);
    expect(window.trimmedTurns).toBe(1);
    expect(window.summaryTokens).toBe(50);
  });

  it("handles an empty history", () => {
    const window = buildWindow([], null, 100);

    expect(window.messages).toEqual([]);
    expect(window.estimatedTokens).toBe(0);
    expect(window.trimmedTurns).toBe(0);
  });
});
