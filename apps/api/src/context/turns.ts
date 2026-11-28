import { estimateTokens } from "./estimate.js";

// One stored, model-facing row. The store returns only user and assistant
// rows, so the model never sees internal markers as their own role.
export type ContextRow = {
  seq: number;
  role: "user" | "assistant";
  content: string;
};

// A user row starts a turn and the assistant rows after it belong to it.
// Leading assistant rows form their own turn; two user rows in a row are two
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
    const tokens = estimateTokens(row.content);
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
