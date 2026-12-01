import type { ConversationMessage } from "@portfolio/shared";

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
//   - a tool row with no call before it is dropped
//   - a call with no result is removed from its assistant row
//   - a second result for the same call is dropped
//   - an assistant row left with no text and no calls is dropped
//
// Rows are written so that none of this happens; the repair is what keeps a
// bug, a crash between writes, or a cut history from being permanent.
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
      removed += 1;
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
