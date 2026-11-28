import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import type { ChatService } from "../services/chatService.js";
import type { CompactionService } from "../services/compaction.js";
import { createChatHandler } from "./chat.js";

const SESSION_ID = "7c9e6679-742f-40de-944b-e07fc1f90ae7";

function makeResponse(order: string[]): Response {
  return {
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn(),
    end: vi.fn(() => {
      order.push("end");
    }),
    on: vi.fn(),
  } as unknown as Response;
}

function makeRequest(): Request {
  return {
    body: { message: "hi", sessionId: SESSION_ID },
    ip: "1.1.1.1",
  } as unknown as Request;
}

describe("createChatHandler compaction wiring", () => {
  it("ends the stream before starting compaction", async () => {
    const order: string[] = [];
    const chatService = {
      streamChat: vi.fn(async (_input, emit) => {
        emit({ type: "complete" });
        order.push("complete");
        return { turnStored: true };
      }),
    } as unknown as ChatService;
    // Never resolves: the handler must not await it.
    const maybeCompact = vi.fn(() => {
      order.push("compact");
      return new Promise<void>(() => {});
    });
    const handler = createChatHandler({
      chatService,
      compaction: { maybeCompact } as unknown as CompactionService,
    });

    await handler(makeRequest(), makeResponse(order));

    expect(order).toEqual(["complete", "end", "compact"]);
    expect(maybeCompact).toHaveBeenCalledWith(SESSION_ID, "1.1.1.1");
  });

  it("does not compact when the turn never reached the store", async () => {
    const order: string[] = [];
    const chatService = {
      streamChat: vi.fn(async () => ({ turnStored: false })),
    } as unknown as ChatService;
    const maybeCompact = vi.fn();
    const handler = createChatHandler({
      chatService,
      compaction: { maybeCompact } as unknown as CompactionService,
    });

    await handler(makeRequest(), makeResponse(order));

    expect(maybeCompact).not.toHaveBeenCalled();
    expect(order).toEqual(["end"]);
  });
});
