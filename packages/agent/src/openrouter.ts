import type { ToolSpec } from "@portfolio/tools";
import type {
  AgentMessage,
  StepFn,
  StepUsage,
  StopReason,
  ToolUseRequest,
} from "./types.js";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

export type ModelProvider = "openrouter" | "openai-compatible";

export type OpenAICompatibleOptions = {
  apiKey: string;
  modelId: string;
  systemPrompt: string;
  toolSpecs: ToolSpec[];
  provider?: ModelProvider | undefined;
  // Whether the configured model accepts OpenRouter's native file parts.
  // Capability config lives with the model settings, not in a model-ID list.
  supportsNativePdf?: boolean | undefined;
  maxOutputTokens?: number | undefined;
  temperature?: number | undefined;
  siteUrl?: string | undefined;
  siteName?: string | undefined;
  baseUrl?: string | undefined;
};

type OpenRouterToolCallDelta = {
  index?: number;
  id?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
};

type OpenAICompatibleChunk = {
  error?: {
    message?: string;
  };
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_details?: unknown;
      tool_calls?: OpenRouterToolCallDelta[];
    };
    finish_reason?: string | null;
  }>;
  // Present on the final chunk when stream_options.include_usage is set.
  // Providers that do not report usage simply omit it, so totals can be
  // under-counts — acceptable for budget enforcement (documented in
  // docs/abuse-proofing-plan.md).
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
};

type PendingToolUse = {
  toolUseId: string;
  name: string;
  inputJson: string;
};

export type ModelEndpointOptions = {
  apiKey: string;
  provider?: ModelProvider | undefined;
  baseUrl?: string | undefined;
  siteUrl?: string | undefined;
  siteName?: string | undefined;
};

// The endpoint and headers every OpenAI-compatible call shares. Kept in one
// place so the streaming step and the non-streaming completion cannot drift.
export function resolveModelEndpoint(options: ModelEndpointOptions): {
  endpoint: string;
  headers: Record<string, string>;
  isOpenRouter: boolean;
} {
  if (!options.apiKey.trim()) {
    throw new Error("The model API key is required");
  }

  const provider = options.provider ?? "openrouter";
  const isOpenRouter = provider === "openrouter";
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.apiKey}`,
    "Content-Type": "application/json",
  };

  if (isOpenRouter && options.siteUrl) {
    headers["HTTP-Referer"] = options.siteUrl;
  }
  if (isOpenRouter && options.siteName) {
    headers["X-OpenRouter-Title"] = options.siteName;
  }

  return { endpoint: `${baseUrl}/chat/completions`, headers, isOpenRouter };
}

function parseChunk(payload: string): OpenAICompatibleChunk | null {
  try {
    const value: unknown = JSON.parse(payload);
    return value && typeof value === "object"
      ? (value as OpenAICompatibleChunk)
      : null;
  } catch {
    return null;
  }
}

// Normalize the provider's stop signal into the small vocabulary the loop
// understands. Unknown values fall back to "unknown" so a new provider reason
// can never be mistaken for a blocked or tool-using response.
export function normalizeStopReason(reason: string | null | undefined): StopReason {
  switch (reason) {
    case "stop":
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "tool_calls":
    case "function_call":
    case "tool_use":
      return "tool_calls";
    case "length":
    case "max_tokens":
      return "max_tokens";
    case "content_filter":
    case "safety":
    case "prohibited_content":
      return "content_filter";
    case "refusal":
      return "refusal";
    default:
      return "unknown";
  }
}

function hasReasoning(
  delta: NonNullable<OpenAICompatibleChunk["choices"]>[number]["delta"],
): boolean {
  return (
    (typeof delta?.reasoning === "string" && delta.reasoning.length > 0) ||
    (Array.isArray(delta?.reasoning_details) && delta.reasoning_details.length > 0)
  );
}

function parseToolInput(inputJson: string): unknown {
  if (inputJson.trim().length === 0) {
    return {};
  }

  try {
    return JSON.parse(inputJson);
  } catch {
    // The loop turns malformed input into a safe tool validation error.
    return {};
  }
}

function containsPdfInput(messages: AgentMessage[]): boolean {
  return messages.some(
    (message) =>
      message.role === "user" &&
      Array.isArray(message.content) &&
      message.content.some((part) => part.type === "file"),
  );
}

// The real StepFn: one streaming OpenAI-compatible Chat Completions call with
// the native message array (history, this turn's request with any attachment
// content parts, and accumulated tool calls/results). OpenRouter is the
// default provider and normalizes tool calls across upstream models; the same
// adapter can point at any OpenAI-compatible endpoint.
export function createOpenAICompatibleStep(
  options: OpenAICompatibleOptions,
): StepFn {
  const { endpoint, headers, isOpenRouter } = resolveModelEndpoint(options);

  const tools = options.toolSpecs.map((spec) => ({
    type: "function" as const,
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.inputJsonSchema,
    },
  }));

  return async ({ messages, signal, onToken, onThinking }) => {
    const hasPdfInput = containsPdfInput(messages);
    if (hasPdfInput && !options.supportsNativePdf) {
      throw new Error("The configured model does not support native PDF input.");
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({
        model: options.modelId,
        messages: [
          { role: "system", content: options.systemPrompt },
          ...messages,
        ],
        tools,
        tool_choice: "auto",
        ...(hasPdfInput && isOpenRouter
          ? { plugins: [{ id: "file-parser", pdf: { engine: "native" } }] }
          : {}),
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: options.maxOutputTokens,
        temperature: options.temperature,
      }),
    });

    if (!response.ok) {
      let message = `Model request failed with status ${response.status}`;
      try {
        const body = (await response.json()) as { error?: { message?: string } };
        if (body.error?.message) {
          message = body.error.message;
        }
      } catch {
        // Keep the status-based error when the response is not JSON.
      }
      throw new Error(message);
    }

    if (!response.body) {
      throw new Error("The model returned an empty response body");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const pendingToolUses = new Map<number, PendingToolUse>();
    let buffer = "";
    let text = "";
    let stopReason: StopReason | undefined;
    let thinking = false;
    let contentStarted = false;
    let streamDone = false;
    const usage: StepUsage = { inputTokens: 0, outputTokens: 0 };

    const processLine = (rawLine: string): boolean => {
      const line = rawLine.trim();
      if (!line || line.startsWith(":") || !line.startsWith("data:")) {
        return false;
      }

      const payload = line.slice("data:".length).trim();
      if (payload === "[DONE]") {
        return true;
      }

      const chunk = parseChunk(payload);
      if (!chunk) {
        return false;
      }
      if (chunk.error?.message) {
        throw new Error(chunk.error.message);
      }

      if (chunk.usage) {
        usage.inputTokens += chunk.usage.prompt_tokens ?? 0;
        usage.outputTokens += chunk.usage.completion_tokens ?? 0;
      }

      const choice = chunk.choices?.[0];
      if (!choice) {
        return false;
      }

      if (choice.finish_reason) {
        stopReason = normalizeStopReason(choice.finish_reason);
      }

      const delta = choice.delta;
      if (!delta) {
        return false;
      }

      const toolCallDeltas = delta.tool_calls ?? [];
      const reasoning = hasReasoning(delta);
      // Providers can interleave reasoning deltas with empty content chunks.
      // Only non-empty content means the model has started writing the
      // answer, so empty chunks must not repeatedly close and reopen the
      // thinking indicator.
      const hasContentDelta =
        typeof delta.content === "string" && delta.content.length > 0;
      if (hasContentDelta) {
        contentStarted = true;
      }

      if (reasoning && !contentStarted && !thinking) {
        thinking = true;
        onThinking("started");
      }

      if (thinking && (hasContentDelta || toolCallDeltas.length > 0)) {
        thinking = false;
        onThinking("stopped");
      }

      if (delta.content) {
        text += delta.content;
        onToken(delta.content);
      }

      for (const toolCall of toolCallDeltas) {
        const index = toolCall.index ?? pendingToolUses.size;
        const pending = pendingToolUses.get(index) ?? {
          toolUseId: toolCall.id ?? `call_${index}`,
          name: "",
          inputJson: "",
        };

        if (toolCall.id) {
          pending.toolUseId = toolCall.id;
        }
        if (toolCall.function?.name) {
          pending.name = toolCall.function.name;
        }
        if (toolCall.function?.arguments) {
          pending.inputJson += toolCall.function.arguments;
        }
        pendingToolUses.set(index, pending);
      }

      return false;
    };

    while (!streamDone) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (processLine(line)) {
          streamDone = true;
          break;
        }
      }
    }

    buffer += decoder.decode();
    if (!streamDone && buffer.trim().length > 0) {
      processLine(buffer);
    }

    if (thinking) {
      onThinking("stopped");
    }

    const toolUses: ToolUseRequest[] = [...pendingToolUses.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, pending]) => ({
        toolUseId: pending.toolUseId,
        name: pending.name,
        input: parseToolInput(pending.inputJson),
      }));

    return { text, toolUses, stopReason: stopReason ?? "unknown", usage };
  };
}

// Backwards-compatible OpenRouter entry point. New wiring should call
// createOpenAICompatibleStep with explicit provider options.
export function createOpenRouterStep(
  options: Omit<OpenAICompatibleOptions, "provider">,
): StepFn {
  return createOpenAICompatibleStep({ ...options, provider: "openrouter" });
}
