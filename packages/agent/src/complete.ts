import type { StepUsage } from "./types.js";
import {
  type ModelEndpointOptions,
  resolveModelEndpoint,
} from "./openrouter.js";

export type CompletionMessage = {
  role: "system" | "user";
  content: string;
};

export type CompleteOptions = ModelEndpointOptions & {
  modelId: string;
  messages: CompletionMessage[];
  maxOutputTokens?: number | undefined;
  temperature?: number | undefined;
  signal?: AbortSignal | undefined;
};

export type CompleteResult = {
  text: string;
  // The provider's raw finish reason, normalized by callers that care.
  finishReason: string | null;
  // Absent when the provider does not report usage.
  usage?: StepUsage | undefined;
};

type CompletionBody = {
  choices?: Array<{
    message?: { content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  error?: { message?: string };
};

// One non-streaming, tool-free completion. Used by the summarizer, which must
// not inherit the portfolio agent's prompt or tool loop.
export async function complete(options: CompleteOptions): Promise<CompleteResult> {
  const { endpoint, headers } = resolveModelEndpoint(options);

  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    signal: options.signal,
    body: JSON.stringify({
      model: options.modelId,
      messages: options.messages,
      stream: false,
      max_tokens: options.maxOutputTokens,
      temperature: options.temperature,
    }),
  });

  if (!response.ok) {
    let message = `Model request failed with status ${response.status}`;
    try {
      const body = (await response.json()) as CompletionBody;
      if (body.error?.message) {
        message = body.error.message;
      }
    } catch {
      // Keep the status-based error when the response is not JSON.
    }
    throw new Error(message);
  }

  const body = (await response.json()) as CompletionBody;
  const choice = body.choices?.[0];

  return {
    text: choice?.message?.content ?? "",
    finishReason: choice?.finish_reason ?? null,
    usage: body.usage
      ? {
          inputTokens: body.usage.prompt_tokens ?? 0,
          outputTokens: body.usage.completion_tokens ?? 0,
        }
      : undefined,
  };
}
