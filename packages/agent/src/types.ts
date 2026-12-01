import type { ChatStreamEvent, TurnRecord } from "@portfolio/shared";
import type { ToolRegistry } from "@portfolio/tools";

// A file the user attached to the current request: base64 payload only, no
// client-side id — that never travels past the wire schema.
export type UserAttachment = {
  name: string;
  mimeType: string;
  data: string;
};

// Multimodal content parts for user messages in OpenRouter's compatible
// shape. Text attachments are inlined; images use image_url; PDFs use a file
// part and are gated to a model configured for native PDF input.
export type UserContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "file"; file: { filename: string; file_data: string } };

export type ToolCallPayload = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

// The native message array sent to the model every step. The loop appends
// the assistant's tool-call messages and the tool results as it runs, so
// each step sees the real conversation shape instead of a serialized prompt.
export type AgentMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | UserContentPart[] }
  | { role: "assistant"; content: string; tool_calls?: ToolCallPayload[] }
  | { role: "tool"; tool_call_id: string; name: string; content: string };

export type AgentStatus = "running" | "complete" | "failed" | "max_steps";

// Provider stop signals are normalized by each StepFn adapter before they
// reach the loop, so the loop never branches on raw provider strings.
export type StopReason =
  | "stop"
  | "tool_calls"
  | "max_tokens"
  | "content_filter"
  | "refusal"
  | "unknown";

// One assistant text message produced by a single model call. A turn can
// contain several: narration before/between tool calls plus the final answer.
export type AssistantTextPart = {
  id: string;
  content: string;
  final: boolean;
};

// A clarifying question produced by a terminal tool. Options are short labels
// the visitor can pick from. The call is stored without a result; the
// visitor's reply to the next request becomes the result of `toolCallId`.
export type AgentQuestion = {
  question: string;
  options: string[];
  toolCallId: string;
};

// Unified state: one object carries steps, status, the message array, and
// the final answer. The loop is a reducer over this — state in, state out —
// which is what makes it unit-testable without mocking HTTP.
export type AgentState = {
  status: AgentStatus;
  steps: number;
  toolCallsUsed: number;
  messages: AgentMessage[];
  // Every assistant text message streamed during this turn, in order. The
  // chat service persists these separately; the final one is `answer`.
  assistantMessages: AssistantTextPart[];
  answer: string;
  // Set when a terminal "question" tool ended the turn. The answer text is
  // the question itself; the call that asked it is recorded like any other
  // step, so the model remembers asking.
  question?: AgentQuestion | undefined;
  // Set when the model hit the output-token cap (stopReason "max_tokens"),
  // so callers can tell a naturally-finished answer from a cut-off one.
  truncated: boolean;
  // Token usage accumulated across all steps of the turn. The chat service
  // feeds this into the daily budget ledger — the circuit breaker that caps
  // the bill when the site is abused.
  usage: StepUsage;
};

// Tokens billed for one model call. Optional in StepResult because fake steps
// in tests omit it; the real OpenRouter step reports it when the provider
// returns usage (stream_options: include_usage).
export type StepUsage = {
  inputTokens: number;
  outputTokens: number;
};

export type ToolUseRequest = {
  toolUseId: string;
  name: string;
  input: unknown;
};

export type StepResult = {
  text: string;
  toolUses: ToolUseRequest[];
  // Optional so scripted fake steps can omit it; absent means "unknown".
  stopReason?: StopReason | undefined;
  usage?: StepUsage | undefined;
};

// One model invocation. Injected into the loop so tests can drive it with a
// scripted fake; the real implementation streams from OpenRouter.
export type StepFn = (args: {
  messages: AgentMessage[];
  signal?: AbortSignal | undefined;
  onToken: (value: string) => void;
  onThinking: (status: "started" | "stopped") => void;
}) => Promise<StepResult>;

export type AgentLoopDeps = {
  step: StepFn;
  tools: ToolRegistry;
  maxIterations: number;
  maxToolCalls: number;
  // Aborted when the HTTP client for this turn disconnects, so a cancelled
  // generation stops burning tokens upstream instead of running to completion
  // into a closed socket.
  signal?: AbortSignal | undefined;
  // Called with what each model step added to the transcript, as soon as the
  // step is whole: an assistant row together with the results of every tool
  // call it made, or the final answer. A call is never reported without its
  // result, so a turn stopped half-way cannot leave one dangling. The one
  // exception is a question: its call is reported open, and the visitor's
  // reply closes it on the next request. Awaited, so rows reach the store in
  // the order the model produced them.
  record?: ((records: TurnRecord[]) => Promise<void> | void) | undefined;
};

export type EmitFn = (event: ChatStreamEvent) => void;
