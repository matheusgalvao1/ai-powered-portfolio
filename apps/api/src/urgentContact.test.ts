import { describe, expect, it, vi } from "vitest";
import {
  buildVisitorNote,
  createRequestUrgentContactTool,
  createToolRegistry,
  createUrgentContactState,
  type UrgentContactNotifier,
} from "@portfolio/tools";
import { createUrgentContactNotifier } from "./notifier.js";

const SESSION = "7c9e6679-742f-40de-944b-e07fc1f90ae7";
const OTHER_SESSION = "9b2f1f1e-0c1a-4f3e-8a4e-6a0f2c3d4b5a";
const START = 1_000_000;

function toolHarness({
  send = vi.fn<UrgentContactNotifier["send"]>(async () => true),
  sessionId = SESSION,
  now = () => START,
}: {
  send?: UrgentContactNotifier["send"];
  sessionId?: string;
  now?: () => number;
} = {}) {
  const state = createUrgentContactState();
  const tool = createRequestUrgentContactTool({
    notifier: { send },
    state,
    sessionId,
    cooldownMs: 60_000,
    now,
  });
  return { tool, send, state };
}

describe("request_urgent_contact", () => {
  it("delivers one note and reports success", async () => {
    const { tool, send } = toolHarness();

    await expect(tool.execute({ note: "I need to speak with him today." })).resolves.toEqual({
      notified: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(buildVisitorNote("I need to speak with him today."));
  });

  it("does not notify twice for the same conversation", async () => {
    const { tool, send } = toolHarness();

    await tool.execute({ note: "First request" });
    await expect(tool.execute({ note: "Second request" })).resolves.toEqual({
      notified: false,
      reason: "already_sent",
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("blocks a different conversation during the global cooldown", async () => {
    const state = createUrgentContactState();
    const send = vi.fn<UrgentContactNotifier["send"]>(async () => true);
    const first = createRequestUrgentContactTool({
      notifier: { send },
      state,
      sessionId: SESSION,
      cooldownMs: 60_000,
      now: () => START,
    });
    const second = createRequestUrgentContactTool({
      notifier: { send },
      state,
      sessionId: OTHER_SESSION,
      cooldownMs: 60_000,
      now: () => START + 1_000,
    });

    await first.execute({ note: "First" });
    await expect(second.execute({ note: "Second" })).resolves.toEqual({
      notified: false,
      reason: "cooldown",
      retryAfterSeconds: 59,
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("allows a later note once the cooldown has passed", async () => {
    const state = createUrgentContactState();
    const send = vi.fn<UrgentContactNotifier["send"]>(async () => true);
    let nowMs = START;

    const toolFor = (sessionId: string) =>
      createRequestUrgentContactTool({
        notifier: { send },
        state,
        sessionId,
        cooldownMs: 60_000,
        now: () => nowMs,
      });

    await toolFor(SESSION).execute({ note: "First" });
    nowMs = START + 61_000;
    await expect(toolFor(OTHER_SESSION).execute({ note: "Second" })).resolves.toEqual({
      notified: true,
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("reports failure without throwing and does not consume the session", async () => {
    const send = vi.fn<UrgentContactNotifier["send"]>(async () => false);
    const { tool, state } = toolHarness({ send });

    await expect(tool.execute({ note: "Please" })).resolves.toEqual({
      notified: false,
      reason: "failed",
    });
    expect(state.notifiedSessions.size).toBe(0);
  });

  it("does not expose the notification channel to the model", () => {
    const { tool } = toolHarness();
    const [spec] = createToolRegistry([tool]).specs();
    const modelFacing = [tool.name, tool.description, JSON.stringify(spec)].join(" ");

    expect(modelFacing).not.toMatch(/telegram|chat[_ -]?id|phone|token/i);
  });
});

describe("visitor note", () => {
  it("quotes the visitor's note on one line", () => {
    expect(buildVisitorNote("  I need\n\nhelp\tnow  ")).toBe(
      [
        "A visitor to your portfolio site asked me to pass along this note:",
        "",
        '"I need help now"',
        "",
        "They're hoping you'll get back to them soon.",
      ].join("\n"),
    );
  });
});

function fakeFetch(response: Partial<Response>): typeof fetch {
  return vi.fn(async () => response as Response) as unknown as typeof fetch;
}

describe("urgent contact notifier", () => {
  it("is absent when either setting is missing", () => {
    expect(createUrgentContactNotifier({})).toBeUndefined();
    expect(createUrgentContactNotifier({ botToken: "123:secret" })).toBeUndefined();
    expect(createUrgentContactNotifier({ chatId: "42" })).toBeUndefined();
  });

  it("posts to the configured destination", async () => {
    const fetchImpl = fakeFetch({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    });
    const notifier = createUrgentContactNotifier({ botToken: "123:secret", chatId: "42" }, fetchImpl);

    await expect(notifier?.send("hello")).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.telegram.org/bot123:secret/sendMessage");
    expect(JSON.parse(String(init.body))).toMatchObject({ chat_id: "42", text: "hello" });
  });

  it("reports provider failures without logging the destination or credential", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = fakeFetch({
      ok: false,
      status: 400,
      json: async () => ({ ok: false, description: "chat not found: 42" }),
    });
    const notifier = createUrgentContactNotifier({ botToken: "123:secret", chatId: "42" }, fetchImpl);

    await expect(notifier?.send("hello")).resolves.toBe(false);

    const logged = errorSpy.mock.calls.flat().join(" ");
    expect(logged).not.toContain("123:secret");
    expect(logged).not.toContain("42");
    errorSpy.mockRestore();
  });

  it("swallows network errors so the agent loop keeps running", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed: https://api.telegram.org/bot123:secret/sendMessage");
    }) as unknown as typeof fetch;
    const notifier = createUrgentContactNotifier({ botToken: "123:secret", chatId: "42" }, fetchImpl);

    await expect(notifier?.send("hello")).resolves.toBe(false);

    const logged = errorSpy.mock.calls.flat().join(" ");
    expect(logged).not.toContain("123:secret");
    errorSpy.mockRestore();
  });
});
