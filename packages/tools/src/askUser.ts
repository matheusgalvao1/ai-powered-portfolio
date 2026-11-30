import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolModule } from "./types.js";

// A question is terminal: the loop stops and the client renders the options.
// The visitor's selection comes back as their next message, so no answer flows
// back into this turn.
export type QuestionRequest = {
  question: string;
  options: string[];
};

const MAX_QUESTION_LENGTH = 300;
const MAX_OPTION_LENGTH = 80;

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
  name: "ask_user",
  description:
    "Ask the visitor a clarifying question with two to four short options. Use it " +
    "only when the answer changes what you would say and the visitor can choose " +
    "from those options. The interface always offers an Other row that focuses " +
    "the chat composer, so do not add one yourself. Calling it ends your turn; " +
    "the visitor's selection arrives as their next message.",
  uiLabel: "Asking a question",
  // The urgent-contact confirmation is the one exception to "questions only
  // for ambiguity", so it is mentioned only when that tool exists.
  guidance: (available) =>
    "### ask_user\n\n" +
    "- Use ask_user to ask a question with two to four short options when the " +
    "visitor's request is genuinely ambiguous, for example which project, role, " +
    "or time period they mean" +
    (available.has("request_urgent_contact")
      ? "; the only other allowed use is the urgent-contact confirmation below"
      : "") +
    ". Ask one question; do not use it for small talk or anything the knowledge " +
    "base already answers. Calling it ends your turn, and the visitor's choice " +
    "arrives as their next message.\n\n",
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
