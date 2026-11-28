import type { ConversationMessage } from "@portfolio/shared";
import { summaryTokens } from "./estimate.js";
import { groupTurns, type ContextRow } from "./turns.js";

export type ModelWindow = {
  messages: ConversationMessage[];
  // Summary plus the messages below.
  estimatedTokens: number;
  summaryTokens: number;
  // Whole turns dropped by the hard cap. Zero in normal operation.
  trimmedTurns: number;
};

function toMessages(rows: readonly ContextRow[]): ConversationMessage[] {
  return rows.map((row) => ({ role: row.role, content: row.content }));
}

export function buildWindow(
  rows: readonly ContextRow[],
  summary: string | null,
  hardCapTokens: number,
): ModelWindow {
  const turns = groupTurns(rows);
  const summaryTokensUsed = summaryTokens(summary);
  const totalTokens =
    summaryTokensUsed + turns.reduce((total, turn) => total + turn.tokens, 0);

  if (totalTokens <= hardCapTokens || turns.length === 0) {
    return {
      messages: toMessages(rows),
      estimatedTokens: totalTokens,
      summaryTokens: summaryTokensUsed,
      trimmedTurns: 0,
    };
  }

  // Drop the oldest whole turns until the rest fits. The newest turn is
  // always kept whole, even when it alone exceeds the cap; a turn is never
  // split.
  let start = 0;
  let remaining = totalTokens;
  while (start < turns.length - 1 && remaining > hardCapTokens) {
    remaining -= turns[start]!.tokens;
    start += 1;
  }

  const keptRows = turns.slice(start).flatMap((turn) => turn.rows);
  return {
    messages: toMessages(keptRows),
    estimatedTokens:
      summaryTokensUsed +
      turns.slice(start).reduce((total, turn) => total + turn.tokens, 0),
    summaryTokens: summaryTokensUsed,
    trimmedTurns: start,
  };
}
