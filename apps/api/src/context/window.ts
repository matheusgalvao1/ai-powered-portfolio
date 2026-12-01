import type { ConversationMessage } from "@portfolio/shared";
import { summaryTokens } from "./estimate.js";
import { repairHistory } from "./repair.js";
import { groupTurns, type ContextRow } from "./turns.js";

export type ModelWindow = {
  messages: ConversationMessage[];
  // Summary plus the messages below.
  estimatedTokens: number;
  summaryTokens: number;
  // Whole turns dropped by the hard cap. Zero in normal operation.
  trimmedTurns: number;
  // Rows or tool calls removed because they did not pair up. Zero in normal
  // operation.
  repairedRows: number;
};

function toMessage(row: ContextRow): ConversationMessage {
  if (row.role === "tool") {
    return {
      role: "tool",
      toolCallId: row.toolCallId ?? "",
      name: row.toolName ?? "",
      content: row.content,
    };
  }
  if (row.role === "assistant") {
    return {
      role: "assistant",
      content: row.content,
      ...(row.toolCalls && row.toolCalls.length > 0
        ? { toolCalls: row.toolCalls }
        : {}),
    };
  }
  return { role: "user", content: row.content };
}

// Every window goes through the repair, so what reaches the model always has
// each tool call directly followed by its result.
function toMessages(rows: readonly ContextRow[]): {
  messages: ConversationMessage[];
  repairedRows: number;
} {
  const { messages, removed } = repairHistory(rows.map(toMessage));
  return { messages, repairedRows: removed };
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
      ...toMessages(rows),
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
    ...toMessages(keptRows),
    estimatedTokens:
      summaryTokensUsed +
      turns.slice(start).reduce((total, turn) => total + turn.tokens, 0),
    summaryTokens: summaryTokensUsed,
    trimmedTurns: start,
  };
}
