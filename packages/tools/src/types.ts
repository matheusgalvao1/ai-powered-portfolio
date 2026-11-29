import type { z } from "zod";

// Provider-agnostic on purpose: this package knows nothing about the model
// provider.
// The agent loop maps ToolSpec.inputJsonSchema into the provider's tool
// config format.
export type ToolSpec = {
  name: string;
  description: string;
  inputJsonSchema: Record<string, unknown>;
};

// A terminal tool ends the turn on success instead of returning its result to
// the model. "question" means the result is a clarifying question the client
// renders as options; the visitor's choice arrives as their next message.
export type TerminalToolKind = "question";

export type RegisteredTool = {
  name: string;
  description: string;
  // Short, user-facing activity label shown in the chat timeline in place of
  // the raw tool name. Required so a new tool cannot ship without one.
  uiLabel: string;
  inputSchema: z.ZodType;
  execute: (input: unknown) => Promise<unknown> | unknown;
  terminal?: TerminalToolKind;
};

// Tool failures are data returned to the model, never exceptions — the loop
// records them as tool results and continues. Messages must stay safe to
// show a model/user (no stack traces).
export type ToolOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: string };
