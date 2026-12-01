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
// the model. "question" means the call is a clarifying question the client
// renders as options; the visitor's reply to the next request becomes the
// result of that call.
export type TerminalToolKind = "question";

// Everything a tool contributes besides its implementation. A tool authors
// these next to its `execute`, so the system prompt can be generated from the
// tools that are actually registered instead of hand-maintained elsewhere.
export type ToolDefinition = {
  name: string;
  description: string;
  // Short, user-facing activity label shown in the chat timeline in place of
  // the raw tool name. Required so a new tool cannot ship without one.
  uiLabel: string;
  // The rules the model reads under this tool's heading in the system prompt.
  // The heading itself is generated from `name`, so a rename cannot leave the
  // section title out of sync. A function form receives the names of the tools
  // registered alongside this one, for guidance that has to adapt (ask_user's
  // notification exception, for example). Text ends with a blank line so
  // consecutive sections are separated.
  guidance: string | ((available: ReadonlySet<string>) => string);
  // Where this section appears in the prompt. Data tools come first, then
  // conversation tools, independent of the order the roster lists them in.
  order: number;
  inputSchema: z.ZodType;
  terminal?: TerminalToolKind;
};

export type RegisteredTool = ToolDefinition & {
  execute: (input: unknown) => Promise<unknown> | unknown;
};

// Per-turn values some tools need. Neither reaches the model: owner
// notifications use them to scope their per-conversation and per-client limits.
export type ToolContext = {
  sessionId: string;
  clientKey: string;
};

// The unit the composition root registers. `create` runs once per turn, which
// is what lets a tool capture turn-scoped values without sharing mutable state
// across concurrent requests.
export type ToolModule = {
  definition: ToolDefinition;
  create: (context: ToolContext) => RegisteredTool;
};

// Tool failures are data returned to the model, never exceptions — the loop
// records them as tool results and continues. Messages must stay safe to
// show a model/user (no stack traces).
export type ToolOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: string };
