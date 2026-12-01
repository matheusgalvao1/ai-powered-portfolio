import {
  WELCOME_GREETING,
  WELCOME_OPTIONS,
  WELCOME_QUESTION,
  WELCOME_TOOL_CALL_ID,
  WELCOME_VISITOR_MESSAGE,
} from "@portfolio/shared";
import { ASK_USER_TOOL_NAME } from "@portfolio/tools";
import type { ModelContext, NewMessage } from "../sessionStore.js";

// The opening every visitor sees before sending anything: the greeting and
// the starter options, shown by the client without a model call. Written
// into a new conversation as the exchange it stands for, so the model reads
// the visitor's first reply as the answer to a question it asked:
//
//   user       Hi
//   assistant  <greeting> + ask_user(<starter question>, <options>)
//
// Both rows are marked as written by the app, so titles and message counts
// leave them out.
export function welcomeOpening(): NewMessage[] {
  return [
    { role: "user", content: WELCOME_VISITOR_MESSAGE, origin: "welcome" },
    {
      role: "assistant",
      content: WELCOME_GREETING,
      toolCalls: [
        {
          id: WELCOME_TOOL_CALL_ID,
          name: ASK_USER_TOOL_NAME,
          arguments: JSON.stringify({
            question: WELCOME_QUESTION,
            options: WELCOME_OPTIONS,
          }),
        },
      ],
      origin: "welcome",
    },
  ];
}

// A conversation gets the opening only when nothing has been stored for it
// yet. One that started before the opening existed is left as it is.
export function isNewConversation(context: ModelContext): boolean {
  return (
    context.rows.length === 0 &&
    context.summary === null &&
    context.summaryThroughSeq === 0
  );
}
