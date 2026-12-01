import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolModule } from "./types.js";

// A question is terminal: the loop stops and the client renders the options.
// The call is stored without a result. The visitor's reply to the next request
// becomes that result, so the model reads its own question, the options it
// offered and the answer as one tool exchange.
export type QuestionRequest = {
  question: string;
  options: string[];
};

const MAX_QUESTION_LENGTH = 300;
const MAX_OPTION_LENGTH = 80;

export const ASK_USER_TOOL_NAME = "ask_user";

const inputSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1)
    .max(MAX_QUESTION_LENGTH)
    .describe("One short question for the visitor, in plain language."),
  options: z
    .array(z.string().trim().min(1).max(MAX_OPTION_LENGTH))
    .min(2)
    .max(4)
    .refine(
      (options) => new Set(options).size === options.length,
      "options must be distinct",
    )
    .describe("Two to four short answers the visitor can pick from."),
});

const definition: ToolDefinition = {
  name: ASK_USER_TOOL_NAME,
  description:
    "Ask the visitor a clarifying question with two to four short options. Use it " +
    "only when the answer changes what you would say and the visitor can choose " +
    "from those options. The interface always offers an Other row that focuses " +
    "the chat composer, so do not add one yourself. Calling it ends your turn; " +
    "the visitor's answer comes back as the result of this call.",
  uiLabel: "Asking a question",
  // The notification confirmation is the one exception to "questions only
  // for ambiguity", so it is mentioned only when that tool exists.
  guidance: (available) =>
    "- Use ask_user to ask a question with two to four short options when the " +
    "visitor's request is genuinely ambiguous, for example which project, role, " +
    "or time period they mean" +
    (available.has("notify_owner")
      ? "; the only other allowed use is the notification confirmation below"
      : "") +
    ". Ask one question; do not use it for small talk or anything the knowledge " +
    "base already answers. Calling it ends your turn. The visitor's answer comes " +
    "back as the result of the call: the option they picked, or a note that they " +
    "answered in their own words, followed by their message. An answer in their " +
    "own words is a normal reply, not an error, so respond to what they " +
    "wrote. Every conversation opens with a fixed greeting and starter menu, " +
    "which appear in your history as an ask_user call. That menu is part of " +
    "the interface, not an example of when to ask: do not offer menus " +
    "otherwise.\n\n",
  order: 50,
  inputSchema,
  terminal: "question",
};

export function createAskUserModule(): ToolModule {
  return {
    definition,
    create: (_context: ToolContext) => ({
      ...definition,
      execute(rawInput) {
        const question = inputSchema.parse(rawInput);
        return question;
      },
    }),
  };
}
