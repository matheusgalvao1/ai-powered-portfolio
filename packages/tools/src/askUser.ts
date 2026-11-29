import { z } from "zod";
import type { RegisteredTool } from "./types.js";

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

export function createAskUserTool(): RegisteredTool {
  return {
    name: "ask_user",
    description:
      "Ask the visitor a clarifying question with two to four short options. Use it " +
      "only when the answer changes what you would say and the visitor can choose " +
      "from those options. The interface always offers an Other row that focuses " +
      "the chat composer, so do not add one yourself. Calling it ends your turn; " +
      "the visitor's selection arrives as their next message.",
    uiLabel: "Asking a question",
    inputSchema,
    terminal: "question",
    execute(rawInput) {
      const question = inputSchema.parse(rawInput);
      return question;
    },
  };
}
