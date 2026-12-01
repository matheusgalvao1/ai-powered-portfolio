import type { StoredToolCall } from "@portfolio/shared";
import { estimateTokens } from "./estimate.js";

// One stored, model-facing row. Assistant rows may carry the tool calls made
// in that response; tool rows carry the result of one call.
export type ContextRow = {
  seq: number;
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: StoredToolCall[];
  toolCallId?: string;
  toolName?: string;
};

// What a row costs in the model's context: its text plus, for an assistant
// row, the tool calls it carries.
export function estimateRowTokens(row: ContextRow): number {
  const calls =
    row.toolCalls && row.toolCalls.length > 0
      ? JSON.stringify(row.toolCalls)
      : "";
  return estimateTokens(row.content + calls);
}

// A user row starts a turn and every assistant and tool row after it belongs
// to it, so a tool call is never separated from its result. Leading rows that
// are not user rows form their own turn; two user rows in a row are two
// turns, which is what a failed request with no reply looks like.
export type Turn = {
  startSeq: number;
  endSeq: number;
  rows: ContextRow[];
  tokens: number;
};

export function groupTurns(rows: readonly ContextRow[]): Turn[] {
  const turns: Turn[] = [];

  for (const row of rows) {
    const tokens = estimateRowTokens(row);
    const last = turns[turns.length - 1];

    if (row.role === "user" || last === undefined) {
      turns.push({
        startSeq: row.seq,
        endSeq: row.seq,
        rows: [row],
        tokens,
      });
      continue;
    }

    last.rows.push(row);
    last.endSeq = row.seq;
    last.tokens += tokens;
  }

  return turns;
}
