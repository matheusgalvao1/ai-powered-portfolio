import {
  OTHER_ANSWER_RESULT,
  resolveQuestionReply,
  type ConversationMessage,
} from "@portfolio/shared";
import { ASK_USER_TOOL_NAME } from "@portfolio/tools";
import type { ContextRow } from "./turns.js";

// A clarifying question the assistant asked and the visitor has not answered
// yet: an ask_user call at the end of the stored history with no result.
export type OpenQuestion = {
  toolCallId: string;
  options: string[];
};

function parseOptions(rawArguments: string): string[] {
  try {
    const input = JSON.parse(rawArguments) as { options?: unknown };
    return Array.isArray(input.options)
      ? input.options.filter(
          (option): option is string => typeof option === "string",
        )
      : [];
  } catch {
    // Unreadable options mean no reply can pick one; every reply is then the
    // visitor answering in their own words.
    return [];
  }
}

export function findOpenQuestion(
  rows: readonly ContextRow[],
): OpenQuestion | null {
  const answered = new Set<string>();

  // Walk back over the results of the last assistant row. Anything else at
  // the end of the history means the conversation has already moved on.
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.role === "tool") {
      if (row.toolCallId) {
        answered.add(row.toolCallId);
      }
      continue;
    }
    if (row.role !== "assistant") {
      return null;
    }
    const call = row.toolCalls?.find(
      (candidate) =>
        candidate.name === ASK_USER_TOOL_NAME && !answered.has(candidate.id),
    );
    return call
      ? { toolCallId: call.id, options: parseOptions(call.arguments) }
      : null;
  }

  return null;
}

export type VisitorInput = {
  // How the request was read, for logs.
  kind: "message" | "option" | "other";
  // What is written to the transcript for this request, in order.
  rows: ConversationMessage[];
  // The row that closes the open question, when there is one. The model must
  // see it before anything else from this request.
  answer: Extract<ConversationMessage, { role: "tool" }> | null;
  // The visitor's message for the model, or null when picking an option was
  // the whole reply.
  message: string | null;
};

// Decides what a request is, given the question it may be answering.
//
// With no open question it is an ordinary message. With one, a reply that
// names an option (its text or its letter) is that option, stored as the
// result of the question and nothing else. Any other reply, and any reply
// that carries attachments, closes the question with a fixed note and is
// then stored as an ordinary message, so long text and files stay a real
// user message.
export function readVisitorInput({
  open,
  message,
  storedMessage,
  hasAttachments,
}: {
  open: OpenQuestion | null;
  message: string;
  // The message as it is stored: with the note listing any attachments.
  storedMessage: string;
  hasAttachments: boolean;
}): VisitorInput {
  const userRow: ConversationMessage = { role: "user", content: storedMessage };

  if (!open) {
    return { kind: "message", rows: [userRow], answer: null, message };
  }

  const reply = resolveQuestionReply(open.options, message);
  if (reply.kind === "option" && !hasAttachments) {
    const answer = {
      role: "tool" as const,
      toolCallId: open.toolCallId,
      name: ASK_USER_TOOL_NAME,
      content: reply.option,
    };
    return { kind: "option", rows: [answer], answer, message: null };
  }

  const answer = {
    role: "tool" as const,
    toolCallId: open.toolCallId,
    name: ASK_USER_TOOL_NAME,
    content: OTHER_ANSWER_RESULT,
  };
  return { kind: "other", rows: [answer, userRow], answer, message };
}
