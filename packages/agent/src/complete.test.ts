import { afterEach, describe, expect, it, vi } from "vitest";
import { complete } from "./complete.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("complete", () => {
  it("sends one non-streaming completion with shared headers", async () => {
    let url: string | undefined;
    let init: { headers?: Record<string, string>; body?: string } | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, options: typeof init) => {
        url = input;
        init = options;
        return jsonResponse({
          choices: [{ message: { content: "summary" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 12, completion_tokens: 7 },
        });
      }),
    );

    const result = await complete({
      provider: "openrouter",
      apiKey: "key",
      modelId: "model/one",
      siteUrl: "https://example.com",
      siteName: "Portfolio",
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Input" },
      ],
      maxOutputTokens: 2_000,
      temperature: 0.2,
    });

    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(init?.headers).toMatchObject({
      Authorization: "Bearer key",
      "HTTP-Referer": "https://example.com",
      "X-OpenRouter-Title": "Portfolio",
    });
    expect(JSON.parse(init?.body ?? "{}")).toEqual({
      model: "model/one",
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Input" },
      ],
      stream: false,
      max_tokens: 2_000,
      temperature: 0.2,
    });
    expect(result).toEqual({
      text: "summary",
      finishReason: "stop",
      usage: { inputTokens: 12, outputTokens: 7 },
    });
  });

  it("omits usage when the provider does not report it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ choices: [{ message: { content: "ok" } }] })),
    );

    const result = await complete({
      apiKey: "key",
      modelId: "model",
      messages: [{ role: "user", content: "Input" }],
    });

    expect(result).toEqual({
      text: "ok",
      finishReason: null,
      usage: undefined,
    });
  });

  it("surfaces the provider error message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: "quota exhausted" } }), {
            status: 429,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );

    await expect(
      complete({
        apiKey: "key",
        modelId: "model",
        messages: [{ role: "user", content: "Input" }],
      }),
    ).rejects.toThrow("quota exhausted");
  });

  it("requires an API key", async () => {
    await expect(
      complete({
        apiKey: " ",
        modelId: "model",
        messages: [{ role: "user", content: "Input" }],
      }),
    ).rejects.toThrow("API key");
  });
});
