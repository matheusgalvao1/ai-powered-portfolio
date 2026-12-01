import { OTHER_ANSWER_RESULT, type ConversationMessage } from "@portfolio/shared";
import { ASK_USER_TOOL_NAME } from "@portfolio/tools";

export type RepairedHistory = {
  messages: ConversationMessage[];
  // Rows or calls that were removed. Zero in normal operation; anything else
  // means the stored transcript held a shape the provider would reject.
  removed: number;
};

// Providers reject a request whose tool calls and results do not pair up:
// every call needs exactly one result directly after the assistant message
// that made it, and a result needs its call. The whole stored history is
// replayed on every request, so one bad row would break a conversation for
// good. This makes any stored shape safe to send:
//
//   - a tool row with no call before it is dropped, unless it is the answer
//     to a question (see below)
//   - a call with no result is removed from its assistant row
//   - a second result for the same call is dropped
//   - an assistant row left with no text and no calls is dropped
//
// Rows are written so that none of this happens; the repair is what keeps a
// bug, a crash between writes, or a cut history from being permanent.
//
// One case is expected rather than a fault. A question and its answer belong
// to different turns: the question ends one, the answer starts the next. When
// the window or a summary cuts between them, the answer arrives here without
// its call. It is the visitor speaking, so it becomes a plain user message;
// the note that they answered in their own words is dropped, because their
// message follows it. Neither counts as removed.
export function repairHistory(
  messages: readonly ConversationMessage[],
): RepairedHistory {
  const repaired: ConversationMessage[] = [];
  let removed = 0;
  let index = 0;

  while (index < messages.length) {
    const message = messages[index]!;

    if (message.role === "tool") {
      // Results are consumed together with their assistant row below, so one
      // seen here has no call before it.
      if (message.name !== ASK_USER_TOOL_NAME) {
        removed += 1;
      } else if (message.content !== OTHER_ANSWER_RESULT) {
        repaired.push({ role: "user", content: message.content });
      }
      index += 1;
      continue;
    }

    if (message.role === "user") {
      repaired.push(message);
      index += 1;
      continue;
    }

    const calls = message.toolCalls ?? [];
    const results = new Map<string, ConversationMessage>();
    let next = index + 1;
    while (next < messages.length && messages[next]!.role === "tool") {
      const result = messages[next]! as Extract<
        ConversationMessage,
        { role: "tool" }
      >;
      const answersCall = calls.some((call) => call.id === result.toolCallId);
      if (answersCall && !results.has(result.toolCallId)) {
        results.set(result.toolCallId, result);
      } else {
        removed += 1;
      }
      next += 1;
    }

    const answered = calls.filter((call) => results.has(call.id));
    removed += calls.length - answered.length;

    if (answered.length > 0) {
      repaired.push({
        role: "assistant",
        content: message.content,
        toolCalls: answered,
      });
      for (const call of answered) {
        repaired.push(results.get(call.id)!);
      }
    } else if (message.content.trim().length > 0) {
      repaired.push({ role: "assistant", content: message.content });
    } else {
      removed += 1;
    }

    index = next;
  }

  return { messages: repaired, removed };
}
