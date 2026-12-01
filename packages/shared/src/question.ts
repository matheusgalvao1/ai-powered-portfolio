// How a visitor's reply to a clarifying question is read. The API and the web
// client share these rules, so the card on screen and the stored transcript
// always agree on what was picked.

// The result stored for a question the visitor answered in their own words.
// Their message follows it as an ordinary user message.
export const OTHER_ANSWER_RESULT =
  "The visitor did not pick an option. They answered in their own words in their next message.";

export type QuestionReply =
  | { kind: "option"; option: string }
  | { kind: "other" };

// The letter shown beside an option: A for the first, B for the second.
export function optionLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

const LETTER_REPLY = /^([a-z])[.)]?$/i;

// A reply picks an option when it is that option's text or its letter
// ("b", "B." and "B)" all pick the second). Anything else is the visitor
// answering in their own words.
export function resolveQuestionReply(
  options: readonly string[],
  text: string,
): QuestionReply {
  const reply = text.trim();
  const lowered = reply.toLowerCase();

  const exact = options.find((option) => option.trim().toLowerCase() === lowered);
  if (exact !== undefined) {
    return { kind: "option", option: exact };
  }

  const letter = LETTER_REPLY.exec(reply);
  if (letter) {
    const index = letter[1]!.toUpperCase().charCodeAt(0) - 65;
    const option = options[index];
    if (option !== undefined) {
      return { kind: "option", option };
    }
  }

  return { kind: "other" };
}
