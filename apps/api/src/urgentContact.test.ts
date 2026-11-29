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
const IP = "203.0.113.10";
const OTHER_IP = "203.0.113.11";
const START = 1_000_000;
const TEN_MINUTES = 10 * 60 * 1000;

function toolHarness({
  send = vi.fn<UrgentContactNotifier["send"]>(async () => true),
  state = createUrgentContactState(),
  sessionId = SESSION,
  clientKey = IP,
  now = () => START,
}: {
  send?: UrgentContactNotifier["send"];
  state?: ReturnType<typeof createUrgentContactState>;
  sessionId?: string;
  clientKey?: string;
  now?: () => number;
} = {}) {
  const tool = createRequestUrgentContactTool({
    notifier: { send },
    state,
    sessionId,
    clientKey,
    now,
  });
  return { tool, send, state };
}

describe("request_urgent_contact", () => {
  it("delivers a note and reports success", async () => {
    const { tool, send } = toolHarness();

    await expect(tool.execute({ note: "I need to speak with him today." })).resolves.toEqual({
      notified: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(buildVisitorNote("I need to speak with him today."));
  });

  it("allows three notes per conversation in a ten-minute window", async () => {
    let nowMs = START;
    const { tool, send } = toolHarness({ now: () => nowMs });

    for (let index = 0; index < 3; index += 1) {
      await expect(tool.execute({ note: `Note ${index}` })).resolves.toEqual({
        notified: true,
      });
      nowMs += 60_000;
    }

    await expect(tool.execute({ note: "Fourth" })).resolves.toEqual({
      notified: false,
      reason: "chat_rate_limited",
      retryAfterSeconds: 420,
    });
    expect(send).toHaveBeenCalledTimes(3);

    // The first note leaves the window ten minutes after it was sent.
    nowMs = START + TEN_MINUTES;
    await expect(tool.execute({ note: "After the window" })).resolves.toEqual({
      notified: true,
    });
  });

  it("caps a conversation at ten notes", async () => {
    let nowMs = START;
    const { tool } = toolHarness({ now: () => nowMs });

    for (let index = 0; index < 10; index += 1) {
      nowMs = START + index * TEN_MINUTES;
      await expect(tool.execute({ note: `Note ${index}` })).resolves.toEqual({
        notified: true,
      });
    }

    nowMs = START + 10 * TEN_MINUTES;
    await expect(tool.execute({ note: "Eleventh" })).resolves.toEqual({
      notified: false,
      reason: "chat_limit",
    });
  });

  it("caps a client at thirty notes without any global limit", async () => {
    const state = createUrgentContactState();
    const send = vi.fn<UrgentContactNotifier["send"]>(async () => true);

    for (let index = 0; index < 30; index += 1) {
      const { tool } = toolHarness({
        state,
        send,
        sessionId: `session-${index}`,
        now: () => START,
      });
      await expect(tool.execute({ note: `Note ${index}` })).resolves.toEqual({
        notified: true,
      });
    }

    const { tool } = toolHarness({
      state,
      send,
      sessionId: "session-30",
      now: () => START,
    });
    await expect(tool.execute({ note: "One more" })).resolves.toEqual({
      notified: false,
      reason: "ip_limit",
    });
    expect(send).toHaveBeenCalledTimes(30);
  });

  it("counts each client separately", async () => {
    const state = createUrgentContactState();
    const send = vi.fn<UrgentContactNotifier["send"]>(async () => true);

    for (let index = 0; index < 30; index += 1) {
      const { tool } = toolHarness({
        state,
        send,
        sessionId: `a-${index}`,
        now: () => START,
      });
      await tool.execute({ note: `A ${index}` });
    }

    const { tool } = toolHarness({
      state,
      send,
      sessionId: "b-0",
      clientKey: OTHER_IP,
      now: () => START,
    });
    await expect(tool.execute({ note: "From another client" })).resolves.toEqual({
      notified: true,
    });
  });

  it("does not consume the limits when delivery fails", async () => {
    const send = vi
      .fn<UrgentContactNotifier["send"]>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const { tool, state } = toolHarness({ send });

    await expect(tool.execute({ note: "Please" })).resolves.toEqual({
      notified: false,
      reason: "failed",
    });
    await expect(tool.execute({ note: "Try again" })).resolves.toEqual({
      notified: true,
    });

    expect(state.chats.get(SESSION)?.total).toBe(1);
    expect(state.ipTotals.get(IP)).toBe(1);
  });

  it("does not expose the notification channel to the model", () => {
    const { tool } = toolHarness();
    const [spec] = createToolRegistry([tool]).specs();
    const modelFacing = [tool.name, tool.description, JSON.stringify(spec)].join(" ");

    expect(modelFacing).not.toMatch(/telegram|chat[_ -]?id|phone|token/i);
  });
});

describe("urgent contact message", () => {
  it("keeps the visitor's note on one line", () => {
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
