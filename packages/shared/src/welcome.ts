// The opening of every conversation. The web client shows the greeting and
// the starter options without a model call. The API writes the same opening
// into a new conversation's history, as if the visitor had said hello and the
// assistant had answered with this greeting and asked this question, so the
// model knows what was on screen when the first reply arrives.

export const WELCOME_GREETING =
  "Welcome to Matheus's portfolio! I'm his AI assistant. Ask me anything about him — I'll answer from his knowledge base.";

export const WELCOME_QUESTION = "What would you like to explore first?";

export const WELCOME_OPTIONS = [
  "Tell me about his experience",
  "Show me his projects",
  "What does he work with?",
  "How can I get in touch?",
] as const;

// What the visitor is taken to have said before the greeting. Never shown.
export const WELCOME_VISITOR_MESSAGE = "Hi";

// The id of the opening question's tool call. Fixed, so two first requests
// for one conversation cannot both answer it.
export const WELCOME_TOOL_CALL_ID = "call_welcome";
