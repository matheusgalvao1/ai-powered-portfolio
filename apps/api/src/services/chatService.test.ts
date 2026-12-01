import { describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import type { ChatStreamEvent, TurnRecord } from "@portfolio/shared";
import {
  MAX_PDF_PAGES,
  OTHER_ANSWER_RESULT,
  WELCOME_GREETING,
  WELCOME_OPTIONS,
  WELCOME_QUESTION,
  WELCOME_TOOL_CALL_ID,
  WELCOME_VISITOR_MESSAGE,
} from "@portfolio/shared";
import { createSessionStore } from "../sessionStore.js";
import { createMemoryBudgetLedger, createSqlBudgetLedger } from "../budget.js";
import { createChatService } from "./chatService.js";
import { welcomeOpening } from "../context/welcome.js";
import type { PortfolioAgent } from "../agent.js";
import type { AgentState } from "@portfolio/agent";

const UUID = "7c9e6679-742f-40de-944b-e07fc1f90ae7";
const INTERRUPTED_MARKER = "[The user stopped this response before it was finished.]";
const FAILED_MARKER = "[The assistant failed to complete this response.]";

function completeState(): AgentState {
  return {
    status: "complete",
    steps: 1,
    toolCallsUsed: 0,
    messages: [],
    assistantMessages: [{ id: "m1", content: "ok", final: true }],
    answer: "ok",
    truncated: false,
    usage: { inputTokens: 10, outputTokens: 5 },
  };
}

type Harness = {
  service: ReturnType<typeof createChatService>;
  events: ChatStreamEvent[];
  agentRun: ReturnType<typeof vi.fn>;
  store: ReturnType<typeof createSessionStore>;
  ledgerHasHeadroom: ReturnType<typeof vi.fn>;
};

type RecordingContext = {
  record?: (records: TurnRecord[]) => Promise<void>;
};

// `recorded` is what the agent loop would report step by step while it runs.
// Conversations start empty here unless `withWelcome` is set, so tests that
// are not about the opening read as plain exchanges.
function makeService(
  agentState: AgentState = completeState(),
  supportsPdfInput = true,
  recorded: TurnRecord[][] = [],
  withWelcome = false,
): Harness {
  const events: ChatStreamEvent[] = [];
  const agentRun = vi.fn(async (_message: string, context: RecordingContext) => {
    for (const batch of recorded) {
      await context.record?.(batch);
    }
    return agentState;
  });
  const ledgerHasHeadroom = vi.fn(async () => true);

  const store = createSessionStore({ dbPath: ":memory:" });
  const ledger = {
    ...createMemoryBudgetLedger({ globalDailyTokens: 1_000_000, perIpDailyTokens: 200_000 }),
    hasHeadroom: ledgerHasHeadroom,
  };

  const service = createChatService({
    agent: { run: agentRun, supportsPdfInput } as unknown as PortfolioAgent,
    store,
    ledger,
    ...(withWelcome ? {} : { opening: () => [] }),
  });

  return { service, events, agentRun, store, ledgerHasHeadroom };
}

const emit = (events: ChatStreamEvent[]) => (event: ChatStreamEvent) => events.push(event);

async function makePdfBase64(pageCount = 1): Promise<string> {
  const document = await PDFDocument.create();
  for (let page = 0; page < pageCount; page += 1) {
    document.addPage();
  }
  return Buffer.from(await document.save()).toString("base64");
}

describe("createChatService", () => {
  it("persists the question and the answer, then signals complete", async () => {
    const harness = makeService();

    await harness.service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([
      { seq: 1, role: "user", content: "hi" },
      { seq: 2, role: "assistant", content: "ok" },
    ]);
    expect(harness.events).toEqual([
      expect.objectContaining({ type: "start", sessionId: UUID }),
      { type: "complete" },
    ]);
  });

  const SEARCH_STEP: TurnRecord[] = [
    {
      role: "assistant",
      content: "Let me check that.",
      toolCalls: [
        { id: "call_1", name: "search_content", arguments: '{"query":"api"}' },
      ],
    },
    {
      role: "tool",
      toolCallId: "call_1",
      name: "search_content",
      content: '{"results":[]}',
    },
  ];

  it("stores each model step in order, tool calls and results included", async () => {
    const state = completeState();
    state.answer = "Final answer.";
    const harness = makeService(state, true, [
      SEARCH_STEP,
      [{ role: "assistant", content: "Final answer." }],
    ]);

    await harness.service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([
      { seq: 1, role: "user", content: "hi" },
      {
        seq: 2,
        role: "assistant",
        content: "Let me check that.",
        toolCalls: [
          { id: "call_1", name: "search_content", arguments: '{"query":"api"}' },
        ],
      },
      {
        seq: 3,
        role: "tool",
        content: '{"results":[]}',
        toolCallId: "call_1",
        toolName: "search_content",
      },
      { seq: 4, role: "assistant", content: "Final answer." },
    ]);
  });

  it("replays a stored tool exchange to the agent on the next turn", async () => {
    const harness = makeService(completeState(), true, [
      SEARCH_STEP,
      [{ role: "assistant", content: "Final answer." }],
    ]);
    await harness.service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    await harness.service.streamChat(
      { message: "and then?", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    const sent = harness.agentRun.mock.calls[1]?.[1] as { messages: unknown[] };
    expect(sent.messages.slice(0, 4)).toEqual([
      { role: "user", content: "hi" },
      SEARCH_STEP[0],
      SEARCH_STEP[1],
      { role: "assistant", content: "Final answer." },
    ]);
  });

  it("leaves a tool result without its call out of the request", async () => {
    const harness = makeService();
    await harness.store.appendMessages(UUID, [
      { role: "user", content: "earlier question" },
      { role: "tool", toolCallId: "call_lost", name: "read_content", content: "{}" },
      { role: "assistant", content: "earlier answer" },
    ]);

    await harness.service.streamChat(
      { message: "follow-up", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    const sent = harness.agentRun.mock.calls[0]?.[1] as { messages: unknown[] };
    expect(sent.messages).toEqual([
      { role: "user", content: "earlier question" },
      { role: "assistant", content: "earlier answer" },
    ]);
  });

  it("keeps the steps that finished when the turn fails afterwards", async () => {
    const state = completeState();
    state.status = "max_steps";
    const harness = makeService(state, true, [SEARCH_STEP]);

    await harness.service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect(
      (await harness.store.loadModelContext(UUID)).rows.map((row) => [
        row.role,
        row.content,
      ]),
    ).toEqual([
      ["user", "hi"],
      ["assistant", "Let me check that."],
      ["tool", '{"results":[]}'],
      ["assistant", FAILED_MARKER],
    ]);
  });

  it("keeps the steps that finished when the visitor stops the turn", async () => {
    const harness = makeService();
    harness.agentRun.mockImplementation(
      async (_message: string, context: RecordingContext) => {
        await context.record?.(SEARCH_STEP);
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      },
    );

    await harness.service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect(
      (await harness.store.loadModelContext(UUID)).rows.map((row) => [
        row.role,
        row.content,
      ]),
    ).toEqual([
      ["user", "hi"],
      ["assistant", "Let me check that."],
      ["tool", '{"results":[]}'],
      ["assistant", INTERRUPTED_MARKER],
    ]);
  });

  const ASK_CALL = {
    id: "call_q",
    name: "ask_user",
    arguments: JSON.stringify({
      question: "Which project?",
      options: ["Portfolio", "Tooling"],
    }),
  };
  const QUESTION_STEP: TurnRecord[] = [
    { role: "assistant", content: "", toolCalls: [ASK_CALL] },
  ];

  function questionState(): AgentState {
    const state = completeState();
    state.answer = "Which project?";
    state.assistantMessages = [];
    state.question = {
      question: "Which project?",
      options: ["Portfolio", "Tooling"],
      toolCallId: "call_q",
    };
    return state;
  }

  // A conversation where the assistant has just asked "Which project?".
  async function askedQuestion(): Promise<Harness> {
    const harness = makeService();
    await harness.store.appendMessage(UUID, "user", "Tell me about his work");
    await harness.store.appendMessages(UUID, QUESTION_STEP);
    return harness;
  }

  const rolesAndContent = async (harness: Harness) =>
    (await harness.store.loadModelContext(UUID)).rows.map((row) => [
      row.role,
      row.content,
    ]);

  it("stores a clarifying question once, as an open call and not as text", async () => {
    const harness = makeService(questionState(), true, [QUESTION_STEP]);

    await harness.service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([
      { seq: 1, role: "user", content: "hi" },
      { seq: 2, role: "assistant", content: "", toolCalls: [ASK_CALL] },
    ]);
    expect(harness.events).toContainEqual({ type: "complete" });
  });

  it("stores a picked option as the result of the question, with no user message", async () => {
    const harness = await askedQuestion();

    await harness.service.streamChat(
      { message: "Tooling", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([
      { seq: 1, role: "user", content: "Tell me about his work" },
      { seq: 2, role: "assistant", content: "", toolCalls: [ASK_CALL] },
      {
        seq: 3,
        role: "tool",
        content: "Tooling",
        toolCallId: "call_q",
        toolName: "ask_user",
      },
      { seq: 4, role: "assistant", content: "ok" },
    ]);

    // The model gets no new user message: its history ends on the answer.
    const [sentMessage, sent] = harness.agentRun.mock.calls[0] as unknown as [
      string | null,
      { messages: unknown[] },
    ];
    expect(sentMessage).toBeNull();
    expect(sent.messages).toEqual([
      { role: "user", content: "Tell me about his work" },
      { role: "assistant", content: "", toolCalls: [ASK_CALL] },
      { role: "tool", toolCallId: "call_q", name: "ask_user", content: "Tooling" },
    ]);
  });

  it("reads a typed letter as the option it stands for", async () => {
    const harness = await askedQuestion();

    await harness.service.streamChat(
      { message: "b", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect((await rolesAndContent(harness))[2]).toEqual(["tool", "Tooling"]);
    expect(harness.agentRun.mock.calls[0]?.[0]).toBeNull();
  });

  it("closes the question and keeps a reply in the visitor's own words as a message", async () => {
    const harness = await askedQuestion();

    await harness.service.streamChat(
      { message: "Show me his CV instead", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect(await rolesAndContent(harness)).toEqual([
      ["user", "Tell me about his work"],
      ["assistant", ""],
      ["tool", OTHER_ANSWER_RESULT],
      ["user", "Show me his CV instead"],
      ["assistant", "ok"],
    ]);

    const [sentMessage, sent] = harness.agentRun.mock.calls[0] as unknown as [
      string | null,
      { messages: Array<{ role: string }> },
    ];
    expect(sentMessage).toBe("Show me his CV instead");
    // The note closes the question in the history; the agent adds the
    // message itself, so it is not in the history twice.
    expect(sent.messages.map((entry) => entry.role)).toEqual([
      "user",
      "assistant",
      "tool",
    ]);
  });

  it("keeps a reply with an attachment as a message even when it names an option", async () => {
    const harness = await askedQuestion();

    await harness.service.streamChat(
      {
        message: "Tooling",
        clientKey: "1.1.1.1",
        sessionId: UUID,
        attachments: [
          {
            id: "a1",
            name: "notes.txt",
            mimeType: "text/plain",
            data: Buffer.from("notes").toString("base64"),
          },
        ],
      },
      emit(harness.events),
    );

    expect((await rolesAndContent(harness)).slice(2, 4)).toEqual([
      ["tool", OTHER_ANSWER_RESULT],
      ["user", "Tooling\n\n[Attached files: notes.txt (text/plain)]"],
    ]);
    expect(harness.agentRun.mock.calls[0]?.[0]).toBe("Tooling");
  });

  it("stores a plain message when another request answered the question first", async () => {
    const harness = await askedQuestion();
    const realAppend = harness.store.appendMessages.bind(harness.store);
    let raced = false;
    harness.store.appendMessages = async (sessionId, messages) => {
      if (!raced) {
        // Another tab answers between this request's read and its write.
        raced = true;
        await realAppend(sessionId, [
          { role: "tool", toolCallId: "call_q", name: "ask_user", content: "Portfolio" },
          { role: "assistant", content: "Portfolio it is." },
        ]);
      }
      return realAppend(sessionId, messages);
    };

    await harness.service.streamChat(
      { message: "Tooling", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect(await rolesAndContent(harness)).toEqual([
      ["user", "Tell me about his work"],
      ["assistant", ""],
      ["tool", "Portfolio"],
      ["assistant", "Portfolio it is."],
      ["user", "Tooling"],
      ["assistant", "ok"],
    ]);
    expect(harness.agentRun.mock.calls[0]?.[0]).toBe("Tooling");
  });

  it("marks a stopped turn after an answered question", async () => {
    const harness = await askedQuestion();
    harness.agentRun.mockImplementation(async () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    });

    const outcome = await harness.service.streamChat(
      { message: "A", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect(outcome).toEqual({ turnStored: true });
    expect((await rolesAndContent(harness)).slice(2)).toEqual([
      ["tool", "Portfolio"],
      ["assistant", INTERRUPTED_MARKER],
    ]);
  });

  describe("the opening of a new conversation", () => {
    const WELCOME_CALL = {
      id: WELCOME_TOOL_CALL_ID,
      name: "ask_user",
      arguments: JSON.stringify({
        question: WELCOME_QUESTION,
        options: WELCOME_OPTIONS,
      }),
    };
    const welcomed = () => makeService(completeState(), true, [], true);

    it("reads a picked starter option as the answer to the opening question", async () => {
      const harness = welcomed();

      await harness.service.streamChat(
        { message: "Show me his projects", clientKey: "1.1.1.1", sessionId: UUID },
        emit(harness.events),
      );

      expect((await harness.store.loadModelContext(UUID)).rows).toEqual([
        { seq: 1, role: "user", content: WELCOME_VISITOR_MESSAGE },
        {
          seq: 2,
          role: "assistant",
          content: WELCOME_GREETING,
          toolCalls: [WELCOME_CALL],
        },
        {
          seq: 3,
          role: "tool",
          content: "Show me his projects",
          toolCallId: WELCOME_TOOL_CALL_ID,
          toolName: "ask_user",
        },
        { seq: 4, role: "assistant", content: "ok" },
      ]);

      const [sentMessage, sent] = harness.agentRun.mock.calls[0] as unknown as [
        string | null,
        { messages: Array<{ role: string }> },
      ];
      expect(sentMessage).toBeNull();
      expect(sent.messages.map((entry) => entry.role)).toEqual([
        "user",
        "assistant",
        "tool",
      ]);
    });

    it("reads a typed letter against the starter options", async () => {
      const harness = welcomed();

      await harness.service.streamChat(
        { message: "C", clientKey: "1.1.1.1", sessionId: UUID },
        emit(harness.events),
      );

      expect((await rolesAndContent(harness))[2]).toEqual([
        "tool",
        WELCOME_OPTIONS[2],
      ]);
    });

    it("keeps a first question typed by the visitor as a message", async () => {
      const harness = welcomed();

      await harness.service.streamChat(
        {
          message: "Does he know Kubernetes?",
          clientKey: "1.1.1.1",
          sessionId: UUID,
        },
        emit(harness.events),
      );

      expect((await rolesAndContent(harness)).slice(2)).toEqual([
        ["tool", OTHER_ANSWER_RESULT],
        ["user", "Does he know Kubernetes?"],
        ["assistant", "ok"],
      ]);
      expect(harness.agentRun.mock.calls[0]?.[0]).toBe("Does he know Kubernetes?");
    });

    it("writes the opening once, not again on later turns", async () => {
      const harness = welcomed();
      for (const message of ["Show me his projects", "And his experience?"]) {
        await harness.service.streamChat(
          { message, clientKey: "1.1.1.1", sessionId: UUID },
          emit(harness.events),
        );
      }

      expect(await rolesAndContent(harness)).toEqual([
        ["user", WELCOME_VISITOR_MESSAGE],
        ["assistant", WELCOME_GREETING],
        ["tool", "Show me his projects"],
        ["assistant", "ok"],
        ["user", "And his experience?"],
        ["assistant", "ok"],
      ]);
    });

    it("leaves a conversation that started before the opening existed as it is", async () => {
      const harness = welcomed();
      await harness.store.appendMessage(UUID, "user", "earlier question");
      await harness.store.appendMessage(UUID, "assistant", "earlier answer");

      await harness.service.streamChat(
        { message: "B", clientKey: "1.1.1.1", sessionId: UUID },
        emit(harness.events),
      );

      expect(await rolesAndContent(harness)).toEqual([
        ["user", "earlier question"],
        ["assistant", "earlier answer"],
        ["user", "B"],
        ["assistant", "ok"],
      ]);
    });

    it("titles the conversation and counts messages from what the visitor did", async () => {
      const picked = welcomed();
      await picked.service.streamChat(
        { message: "Show me his projects", clientKey: "1.1.1.1", sessionId: UUID },
        emit(picked.events),
      );
      // The seeded "Hi" and greeting are not counted: the pick and the answer are.
      expect((await picked.store.dashboardOverview("all")).conversations[0]).toMatchObject({
        title: "Show me his projects",
        messageCount: 2,
        latestMessage: "ok",
      });

      const typed = welcomed();
      await typed.service.streamChat(
        { message: "Does he know Kubernetes?", clientKey: "1.1.1.1", sessionId: UUID },
        emit(typed.events),
      );
      expect((await typed.store.dashboardOverview("all")).conversations[0]).toMatchObject({
        title: "Does he know Kubernetes?",
        messageCount: 2,
      });
      expect((await typed.store.dashboardOverview("all")).messagesInRange).toBe(2);
    });

    it("writes one opening when two first requests arrive together", async () => {
      const harness = welcomed();
      const realAppend = harness.store.appendMessages.bind(harness.store);
      let raced = false;
      harness.store.appendMessages = async (sessionId, messages) => {
        if (!raced) {
          // Another first request lands between this one's read and write.
          raced = true;
          await realAppend(sessionId, [
            ...welcomeOpening(),
            {
              role: "tool",
              toolCallId: WELCOME_TOOL_CALL_ID,
              name: "ask_user",
              content: WELCOME_OPTIONS[0],
            },
          ]);
        }
        return realAppend(sessionId, messages);
      };

      await harness.service.streamChat(
        { message: "Show me his projects", clientKey: "1.1.1.1", sessionId: UUID },
        emit(harness.events),
      );

      expect(await rolesAndContent(harness)).toEqual([
        ["user", WELCOME_VISITOR_MESSAGE],
        ["assistant", WELCOME_GREETING],
        ["tool", WELCOME_OPTIONS[0]],
        ["user", "Show me his projects"],
        ["assistant", "ok"],
      ]);
    });
  });

  it("feeds prior stored history to the agent", async () => {
    const harness = makeService();
    await harness.store.appendMessage(UUID, "user", "earlier question");
    await harness.store.appendMessage(UUID, "assistant", "earlier answer");

    await harness.service.streamChat(
      { message: "follow-up", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    const sent = harness.agentRun.mock.calls[0]?.[1] as {
      summary: string | null;
      messages: Array<{ content: string }>;
      sessionId: string;
      clientKey: string;
    };
    expect(sent.summary).toBeNull();
    expect(sent.messages).toEqual([
      { role: "user", content: "earlier question" },
      { role: "assistant", content: "earlier answer" },
    ]);
    expect(sent.sessionId).toBe(UUID);
    expect(sent.clientKey).toBe("1.1.1.1");
    expect(harness.agentRun.mock.calls[0]?.[0]).toBe("follow-up");
  });

  it("passes a stored summary to the agent", async () => {
    const harness = makeService();
    await harness.store.appendMessage(UUID, "user", "earlier question");
    await harness.store.appendMessage(UUID, "assistant", "earlier answer");
    await harness.store.saveSummary(UUID, {
      summary: "Earlier summary.",
      throughSeq: 2,
      expectedThroughSeq: 0,
    });

    await harness.service.streamChat(
      { message: "follow-up", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    const context = harness.agentRun.mock.calls[0]?.[1] as {
      summary: string | null;
    };
    expect(context.summary).toBe("Earlier summary.");
  });

  it("emits BUDGET_EXHAUSTED, runs no agent, and persists nothing", async () => {
    const harness = makeService();
    harness.ledgerHasHeadroom.mockReturnValue(false);

    await harness.service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect(harness.agentRun).not.toHaveBeenCalled();
    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([]);
    expect(harness.events).toEqual([
      {
        type: "error",
        code: "BUDGET_EXHAUSTED",
        message: expect.stringContaining("daily usage limit"),
      },
    ]);
  });

  it("records usage with the client key and session id", async () => {
    let current = new Date("2026-10-03T10:00:00Z");
    const events: ChatStreamEvent[] = [];
    const store = createSessionStore({ dbPath: ":memory:", now: () => current });
    const ledger = createSqlBudgetLedger({
      store,
      globalDailyTokens: 1_000_000,
      perIpDailyTokens: 200_000,
      now: () => current,
    });
    const agentRun = vi.fn(async () => completeState());
    const service = createChatService({
      agent: { run: agentRun, supportsPdfInput: true } as unknown as PortfolioAgent,
      store,
      ledger,
    });

    await service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      (event) => events.push(event),
    );

    expect(await store.usageTokensSince("1.1.1.1", "2026-10-03T00:00:00.000Z")).toBe(15);
  });

  it("keeps the transcript consistent when the client aborts", async () => {
    const harness = makeService();
    harness.agentRun.mockImplementation(async () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    });

    await harness.service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([
      { seq: 1, role: "user", content: "hi" },
      { seq: 2, role: "assistant", content: INTERRUPTED_MARKER },
    ]);
    expect(harness.events.some((event) => event.type === "error")).toBe(false);
  });

  it("stores a failure marker when the agent hits the iteration cap", async () => {
    const state = completeState();
    state.status = "max_steps";
    const harness = makeService(state);

    await harness.service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([
      { seq: 1, role: "user", content: "hi" },
      { seq: 2, role: "assistant", content: FAILED_MARKER },
    ]);
    expect(harness.events.some((event) => event.type === "error")).toBe(true);
  });

  it("stores a failure marker when the agent rejects the response", async () => {
    const state = completeState();
    state.status = "failed";
    const harness = makeService(state);

    await harness.service.streamChat(
      { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([
      { seq: 1, role: "user", content: "hi" },
      { seq: 2, role: "assistant", content: FAILED_MARKER },
    ]);
    expect(harness.events.some((event) => event.type === "error")).toBe(true);
  });

  it("records the attachment note in the stored question", async () => {
    const harness = makeService();
    await harness.service.streamChat(
      {
        message: "look",
        clientKey: "1.1.1.1",
        sessionId: UUID,
        attachments: [
          { id: "a1", name: "jd.txt", mimeType: "text/plain", data: "aGVsbG8=" },
        ],
      },
      emit(harness.events),
    );

    const stored = (await harness.store.loadModelContext(UUID)).rows;
    expect(stored[0]?.content).toContain("[Attached files: jd.txt (text/plain)]");
  });

  it("passes a validated PDF to the agent but stores only its attachment note", async () => {
    const harness = makeService();
    const data = await makePdfBase64();

    await harness.service.streamChat(
      {
        message: "Summarize this",
        clientKey: "1.1.1.1",
        sessionId: UUID,
        attachments: [{ id: "pdf1", name: "report.pdf", mimeType: "application/pdf", data }],
      },
      emit(harness.events),
    );

    expect(harness.agentRun.mock.calls[0]?.[2]).toEqual([
      { name: "report.pdf", mimeType: "application/pdf", data },
    ]);
    const stored = (await harness.store.loadModelContext(UUID)).rows;
    expect(stored[0]?.content).toContain("[Attached files: report.pdf (application/pdf)]");
    expect(stored[0]?.content).not.toContain(data);
  });

  it("rejects invalid PDFs before persisting or calling the agent", async () => {
    const harness = makeService();

    await harness.service.streamChat(
      {
        message: "Summarize this",
        clientKey: "1.1.1.1",
        sessionId: UUID,
        attachments: [
          {
            id: "pdf1",
            name: "broken.pdf",
            mimeType: "application/pdf",
            data: Buffer.from("not a PDF").toString("base64"),
          },
        ],
      },
      emit(harness.events),
    );

    expect(harness.agentRun).not.toHaveBeenCalled();
    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([]);
    expect(harness.events).toEqual([
      expect.objectContaining({ type: "error", code: "VALIDATION_ERROR" }),
    ]);
  });

  it("rejects over-page-limit PDFs before persisting or calling the agent", async () => {
    const harness = makeService();

    await harness.service.streamChat(
      {
        message: "Summarize this",
        clientKey: "1.1.1.1",
        sessionId: UUID,
        attachments: [
          {
            id: "pdf1",
            name: "long-report.pdf",
            mimeType: "application/pdf",
            data: await makePdfBase64(MAX_PDF_PAGES + 1),
          },
        ],
      },
      emit(harness.events),
    );

    expect(harness.agentRun).not.toHaveBeenCalled();
    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([]);
    expect(harness.events).toEqual([
      expect.objectContaining({ type: "error", code: "VALIDATION_ERROR" }),
    ]);
  });

  it("rejects PDFs when the configured model does not support native file input", async () => {
    const harness = makeService(completeState(), false);

    await harness.service.streamChat(
      {
        message: "Summarize this",
        clientKey: "1.1.1.1",
        sessionId: UUID,
        attachments: [
          { id: "pdf1", name: "report.pdf", mimeType: "application/pdf", data: "JVBERi0x" },
        ],
      },
      emit(harness.events),
    );

    expect(harness.agentRun).not.toHaveBeenCalled();
    expect((await harness.store.loadModelContext(UUID)).rows).toEqual([]);
    expect(harness.events).toEqual([
      expect.objectContaining({
        type: "error",
        message: expect.stringContaining("PDF attachments are not enabled"),
      }),
    ]);
  });

  it("reports whether the turn reached the store", async () => {
    const harness = makeService();
    expect(
      await harness.service.streamChat(
        { message: "hi", clientKey: "1.1.1.1", sessionId: UUID },
        emit(harness.events),
      ),
    ).toEqual({ turnStored: true });

    harness.ledgerHasHeadroom.mockReturnValue(false);
    expect(
      await harness.service.streamChat(
        { message: "again", clientKey: "1.1.1.1", sessionId: UUID },
        emit(harness.events),
      ),
    ).toEqual({ turnStored: false });

    const aborted = makeService();
    aborted.agentRun.mockImplementation(async () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    });
    expect(
      await aborted.service.streamChat(
        { message: "stop", clientKey: "1.1.1.1", sessionId: UUID },
        emit(aborted.events),
      ),
    ).toEqual({ turnStored: true });
  });

  it("sends only the token-bounded window from a long history", async () => {
    const harness = makeService();
    // 60 rows of roughly 570 tokens each: well past the 24k hard cap.
    const chunk = "x".repeat(2_000);
    for (let index = 0; index < 60; index += 1) {
      await harness.store.appendMessage(
        UUID,
        index % 2 === 0 ? "user" : "assistant",
        chunk,
      );
    }

    await harness.service.streamChat(
      { message: "next", clientKey: "1.1.1.1", sessionId: UUID },
      emit(harness.events),
    );

    const context = harness.agentRun.mock.calls[0]?.[1] as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(context.messages.length).toBeLessThan(60);
    expect(context.messages[0]?.role).toBe("user");
    expect(context.messages.at(-1)?.role).toBe("assistant");
  });
});
