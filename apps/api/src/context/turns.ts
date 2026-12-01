import type { ConversationMessage, StoredToolCall } from "@portfolio/shared";
import { ASK_USER_TOOL_NAME } from "@portfolio/tools";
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

// Rows about to be written, in the shape the window is built from. They take
// the sequence numbers that follow `afterSeq`.
export function asContextRows(
  messages: readonly ConversationMessage[],
  afterSeq: number,
): ContextRow[] {
  return messages.map((message, index) => {
    const seq = afterSeq + index + 1;
    if (message.role === "tool") {
      return {
        seq,
        role: "tool",
        content: message.content,
        toolCallId: message.toolCallId,
        toolName: message.name,
      };
    }
    if (message.role === "assistant") {
      return {
        seq,
        role: "assistant",
        content: message.content,
        ...(message.toolCalls && message.toolCalls.length > 0
          ? { toolCalls: message.toolCalls }
          : {}),
      };
    }
    return { seq, role: "user", content: message.content };
  });
}

// What a row costs in the model's context: its text plus, for an assistant
// row, the tool calls it carries.
export function estimateRowTokens(row: ContextRow): number {
  const calls =
    row.toolCalls && row.toolCalls.length > 0
      ? JSON.stringify(row.toolCalls)
      : "";
  return estimateTokens(row.content + calls);
}

// A turn starts where the visitor speaks and runs until they speak again. The
// visitor speaks with a user row, or by answering a question: that answer is
// stored as the result of the ask_user call, not as a user row. Every other
// assistant and tool row belongs to the turn before it, so a lookup is never
// separated from its result.
//
// A reply typed in the visitor's own words is two rows, the note that closes
// the question and then their message. They are one turn.
//
// The question itself stays in the turn that asked it, and its answer starts
// the next one. A cut between the two is handled by repairHistory.
//
// Leading rows that are not visitor input form their own turn; two user rows
// in a row are two turns, which is what a failed request with no reply looks
// like.
export type Turn = {
  startSeq: number;
  endSeq: number;
  rows: ContextRow[];
  tokens: number;
};

export function isQuestionAnswer(row: ContextRow): boolean {
  return row.role === "tool" && row.toolName === ASK_USER_TOOL_NAME;
}

function startsTurn(row: ContextRow, current: Turn): boolean {
  if (isQuestionAnswer(row)) {
    return true;
  }
  if (row.role !== "user") {
    return false;
  }
  const onlyRow = current.rows.length === 1 ? current.rows[0] : undefined;
  return !(onlyRow && isQuestionAnswer(onlyRow));
}

export function groupTurns(rows: readonly ContextRow[]): Turn[] {
  const turns: Turn[] = [];

  for (const row of rows) {
    const tokens = estimateRowTokens(row);
    const last = turns[turns.length - 1];

    if (last === undefined || startsTurn(row, last)) {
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
