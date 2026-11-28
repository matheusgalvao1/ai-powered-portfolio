import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolSpec } from "@portfolio/tools";
import {
  createOpenAICompatibleStep,
  createOpenRouterStep,
  normalizeStopReason,
} from "./openrouter.js";

const TOOL_SPEC: ToolSpec = {
  name: "test_tool",
  description: "Example tool used by the streaming test.",
  inputJsonSchema: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
};

function responseFor(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function chunk(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createOpenRouterStep", () => {
  it("streams text and reasoning events while sending the native message array", async () => {
    let requestBody: string | undefined;
    const fetchMock = vi.fn(async (_input: unknown, init?: { body?: string }) => {
      requestBody = init?.body;
      return responseFor(
        ": OPENROUTER PROCESSING\n\n" +
          chunk({ choices: [{ delta: { reasoning: "plan" } }] }) +
          chunk({ choices: [{ delta: { content: "Answer" } }] }) +
          chunk({ choices: [{ delta: {}, finish_reason: "stop" }] }) +
          "data: [DONE]\n\n",
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const tokens: string[] = [];
    const thinking: string[] = [];
    const step = createOpenRouterStep({
      apiKey: "test-key",
      modelId: "z-ai/glm-5",
      systemPrompt: "Be helpful.",
      toolSpecs: [],
    });

    const result = await step({
      messages: [
        { role: "user", content: "First question" },
        { role: "assistant", content: "First answer" },
        { role: "user", content: "Question" },
      ],
      onToken: (value) => tokens.push(value),
      onThinking: (status) => thinking.push(status),
    });

    expect(result).toMatchObject({ text: "Answer", stopReason: "stop", toolUses: [] });
    expect(tokens).toEqual(["Answer"]);
    expect(thinking).toEqual(["started", "stopped"]);

    const body = JSON.parse(requestBody ?? "{}") as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages).toEqual([
      { role: "system", content: "Be helpful." },
      { role: "user", content: "First question" },
      { role: "assistant", content: "First answer" },
      { role: "user", content: "Question" },
    ]);
  });

  it("keeps one thinking block across interleaved reasoning and empty content", async () => {
    const fetchMock = vi.fn(async () =>
      responseFor(
        chunk({ choices: [{ delta: { reasoning: "first" } }] }) +
          chunk({ choices: [{ delta: { content: "" } }] }) +
          chunk({ choices: [{ delta: { reasoning: "second" } }] }) +
          chunk({ choices: [{ delta: { content: "Answer" } }] }) +
          chunk({ choices: [{ delta: { reasoning: "third" } }] }) +
          chunk({ choices: [{ delta: { content: " continues" } }] }) +
          "data: [DONE]\n\n",
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const thinking: string[] = [];
    const step = createOpenRouterStep({
      apiKey: "test-key",
      modelId: "z-ai/glm-5",
      systemPrompt: "Be helpful.",
      toolSpecs: [],
    });

    const result = await step({
      messages: [{ role: "user", content: "Question" }],
      onToken: () => {},
      onThinking: (status) => thinking.push(status),
    });

    expect(thinking).toEqual(["started", "stopped"]);
    expect(result.text).toBe("Answer continues");
  });

  it("assembles streamed tool-call arguments", async () => {
    const fetchMock = vi.fn(async () =>
      responseFor(
        chunk({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    function: { name: "test_tool", arguments: "{\"limit\":" },
                  },
                ],
              },
            },
          ],
        }) +
          chunk({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, function: { arguments: "5}" } },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          }) +
          "data: [DONE]\n\n",
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const step = createOpenRouterStep({
      apiKey: "test-key",
      modelId: "z-ai/glm-5",
      systemPrompt: "Be helpful.",
      toolSpecs: [TOOL_SPEC],
    });

    const result = await step({
      messages: [{ role: "user", content: "List projects" }],
      onToken: () => {},
      onThinking: () => {},
    });

    expect(result.stopReason).toBe("tool_calls");
    expect(result.toolUses).toEqual([
      {
        toolUseId: "call_1",
        name: "test_tool",
        input: { limit: 5 },
      },
    ]);
  });

  it("forwards multimodal content parts from user messages verbatim", async () => {
    let requestBody: string | undefined;
    const fetchMock = vi.fn(async (_input: unknown, init?: { body?: string }) => {
      requestBody = init?.body;
      return responseFor(
        chunk({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }) +
          "data: [DONE]\n\n",
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const step = createOpenRouterStep({
      apiKey: "test-key",
      modelId: "z-ai/glm-5",
      systemPrompt: "Be helpful.",
      toolSpecs: [],
    });

    await step({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe the attachments" },
            { type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } },
          ],
        },
      ],
      onToken: () => {},
      onThinking: () => {},
    });

    const body = JSON.parse(requestBody ?? "{}") as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const userContent = body.messages[1]?.content as Array<Record<string, unknown>>;

    expect(Array.isArray(userContent)).toBe(true);
    expect(userContent[0]).toEqual({ type: "text", text: "Describe the attachments" });
    expect(userContent[1]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,aGVsbG8=" },
    });
  });

  it("sends PDF input to GPT Luna using OpenRouter native PDF processing", async () => {
    let requestBody: string | undefined;
    const fetchMock = vi.fn(async (_input: unknown, init?: { body?: string }) => {
      requestBody = init?.body;
      return responseFor(
        chunk({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }) +
          "data: [DONE]\n\n",
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const step = createOpenRouterStep({
      apiKey: "test-key",
      modelId: "~openai/gpt-luna-latest",
      supportsNativePdf: true,
      systemPrompt: "Be helpful.",
      toolSpecs: [],
    });

    await step({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Summarize this PDF" },
            {
              type: "file",
              file: {
                filename: "report.pdf",
                file_data: "data:application/pdf;base64,JVBERi0x",
              },
            },
          ],
        },
      ],
      onToken: () => {},
      onThinking: () => {},
    });

    const body = JSON.parse(requestBody ?? "{}") as {
      plugins: Array<{ id: string; pdf: { engine: string } }>;
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(body.plugins).toEqual([{ id: "file-parser", pdf: { engine: "native" } }]);
    expect(body.messages[1]?.content).toEqual([
      { type: "text", text: "Summarize this PDF" },
      {
        type: "file",
        file: {
          filename: "report.pdf",
          file_data: "data:application/pdf;base64,JVBERi0x",
        },
      },
    ]);
  });

  it("does not send native PDF parts to unsupported models", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const step = createOpenRouterStep({
      apiKey: "test-key",
      modelId: "z-ai/glm-5",
      systemPrompt: "Be helpful.",
      toolSpecs: [],
    });

    await expect(
      step({
        messages: [
          {
            role: "user",
            content: [
              {
                type: "file",
                file: { filename: "report.pdf", file_data: "data:application/pdf;base64,JVBERi0x" },
              },
            ],
          },
        ],
        onToken: () => {},
        onThinking: () => {},
      }),
    ).rejects.toThrow("does not support native PDF input");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("omits OpenRouter-only headers and plugins for a generic provider", async () => {
    let request: { headers?: Record<string, string>; body?: string } | undefined;
    const fetchMock = vi.fn(
      async (_input: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
        request = { headers: init?.headers, body: init?.body };
        return responseFor(
          chunk({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }) +
            "data: [DONE]\n\n",
        );
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const step = createOpenAICompatibleStep({
      provider: "openai-compatible",
      apiKey: "test-key",
      baseUrl: "https://model.example/v1",
      modelId: "example/model",
      supportsNativePdf: true,
      systemPrompt: "Be helpful.",
      siteUrl: "https://portfolio.example",
      siteName: "Portfolio",
      toolSpecs: [],
    });

    await step({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Summarize this PDF" },
            {
              type: "file",
              file: { filename: "report.pdf", file_data: "data:application/pdf;base64,JVBERi0x" },
            },
          ],
        },
      ],
      onToken: () => {},
      onThinking: () => {},
    });

    const headers = request?.headers ?? {};
    expect(headers["HTTP-Referer"]).toBeUndefined();
    expect(headers["X-OpenRouter-Title"]).toBeUndefined();
    const body = JSON.parse(request?.body ?? "{}") as { plugins?: unknown };
    expect(body.plugins).toBeUndefined();
  });
});

describe("normalizeStopReason", () => {
  it("maps provider values onto the loop vocabulary", () => {
    expect(normalizeStopReason("stop")).toBe("stop");
    expect(normalizeStopReason("end_turn")).toBe("stop");
    expect(normalizeStopReason("stop_sequence")).toBe("stop");
    expect(normalizeStopReason("tool_calls")).toBe("tool_calls");
    expect(normalizeStopReason("function_call")).toBe("tool_calls");
    expect(normalizeStopReason("tool_use")).toBe("tool_calls");
    expect(normalizeStopReason("length")).toBe("max_tokens");
    expect(normalizeStopReason("max_tokens")).toBe("max_tokens");
    expect(normalizeStopReason("content_filter")).toBe("content_filter");
    expect(normalizeStopReason("safety")).toBe("content_filter");
    expect(normalizeStopReason("refusal")).toBe("refusal");
  });

  it("treats missing and unknown reasons as unknown", () => {
    expect(normalizeStopReason(undefined)).toBe("unknown");
    expect(normalizeStopReason(null)).toBe("unknown");
    expect(normalizeStopReason("insufficient_system_resource")).toBe("unknown");
  });
});
