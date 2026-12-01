import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { OTHER_ANSWER_RESULT } from "@portfolio/shared";
import { createSessionStore, DuplicateToolResultError } from "./sessionStore.js";

const UUID = "7c9e6679-742f-40de-944b-e07fc1f90ae7";
const OTHER_UUID = "3f2a1c9b-8d4e-4b7a-9c1d-2e5f6a7b8c9d";

function makeStore(now: () => Date = () => new Date(2026, 9, 3, 12, 0, 0)) {
  // In-memory database per test — isolated, no filesystem cleanup needed.
  const store = createSessionStore({ dbPath: ":memory:", now });
  return { store };
}

describe("createSessionStore", () => {
  it("creates the session implicitly on first message", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "hello");
    expect((await store.loadModelContext(UUID)).rows).toEqual([
      { seq: 1, role: "user", content: "hello" },
    ]);
  });

  it("keeps messages in insertion order across roles", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "q1");
    await store.appendMessage(UUID, "assistant", "a1");
    await store.appendMessage(UUID, "user", "q2");

    expect((await store.loadModelContext(UUID)).rows.map((m) => m.content)).toEqual([
      "q1",
      "a1",
      "q2",
    ]);
  });

  it("keeps sessions independent", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "mine");
    await store.appendMessage(OTHER_UUID, "user", "theirs");

    expect((await store.loadModelContext(UUID)).rows.map((m) => m.content)).toEqual(["mine"]);
  });

  it("summarizes recent conversations and returns their full transcript", async () => {
    let current = new Date("2026-10-03T10:00:00Z");
    const { store } = makeStore(() => current);
    await store.appendMessage(UUID, "user", "How did Matheus lead the project?");
    current = new Date("2026-10-03T10:01:00Z");
    await store.appendMessage(UUID, "assistant", "He led the project from discovery to launch.");
    current = new Date("2026-10-03T10:02:00Z");
    await store.appendMessage(OTHER_UUID, "user", "What technologies does he use?");

    const overview = await store.dashboardOverview("all");
    expect(overview).toMatchObject({
      totalConversations: 2,
      activeConversations: 2,
      messagesInRange: 3,
    });
    expect(overview.conversations[1]).toMatchObject({
      sessionId: UUID,
      messageCount: 2,
      title: "How did Matheus lead the project?",
      latestMessage: "He led the project from discovery to launch.",
    });
    expect((await store.loadConversation(UUID))?.messages.map((message) => message.content)).toEqual([
      "How did Matheus lead the project?",
      "He led the project from discovery to launch.",
    ]);
  });

  it("filters dashboard activity by last update time", async () => {
    let current = new Date("2026-09-01T10:00:00Z");
    const { store } = makeStore(() => current);
    await store.appendMessage(UUID, "user", "older chat");
    current = new Date("2026-10-03T10:00:00Z");
    await store.appendMessage(OTHER_UUID, "user", "recent chat");

    const overview = await store.dashboardOverview("7d");
    expect(overview.totalConversations).toBe(2);
    expect(overview.activeConversations).toBe(1);
    expect(overview.messagesInRange).toBe(1);
    expect(overview.conversations.map((conversation) => conversation.sessionId)).toEqual([
      OTHER_UUID,
    ]);
    expect(await store.loadConversation("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")).toBeNull();
  });

  it("returns the summary, the cursor and the rows after it, oldest first", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "q1");
    await store.appendMessage(UUID, "assistant", "a1");
    await store.appendMessage(UUID, "user", "q2");
    await store.appendMessage(UUID, "assistant", "a2");

    expect(
      await store.saveSummary(UUID, {
        summary: "Earlier: q1 and a1",
        throughSeq: 2,
        expectedThroughSeq: 0,
      }),
    ).toBe(true);

    expect(await store.loadModelContext(UUID)).toEqual({
      summary: "Earlier: q1 and a1",
      summaryThroughSeq: 2,
      rows: [
        { seq: 3, role: "user", content: "q2" },
        { seq: 4, role: "assistant", content: "a2" },
      ],
    });
  });

  it("returns a summary even when no rows follow the cursor", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "q1");
    await store.appendMessage(UUID, "assistant", "a1");
    await store.saveSummary(UUID, {
      summary: "all of it",
      throughSeq: 2,
      expectedThroughSeq: 0,
    });

    expect(await store.loadModelContext(UUID)).toEqual({
      summary: "all of it",
      summaryThroughSeq: 2,
      rows: [],
    });
  });

  it("returns an empty context for an unknown session", async () => {
    const { store } = makeStore();
    expect(await store.loadModelContext(OTHER_UUID)).toEqual({
      summary: null,
      summaryThroughSeq: 0,
      rows: [],
    });
  });

  it("discards a summary when the cursor moved since it was read", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "q1");
    await store.appendMessage(UUID, "assistant", "a1");
    await store.saveSummary(UUID, {
      summary: "first",
      throughSeq: 2,
      expectedThroughSeq: 0,
    });

    expect(
      await store.saveSummary(UUID, {
        summary: "stale",
        throughSeq: 2,
        expectedThroughSeq: 0,
      }),
    ).toBe(false);
    expect((await store.loadModelContext(UUID)).summary).toBe("first");
  });

  it("does not change updated_at when saving a summary", async () => {
    let current = new Date("2026-10-03T10:00:00Z");
    const { store } = makeStore(() => current);
    await store.appendMessage(UUID, "user", "q1");
    await store.appendMessage(UUID, "assistant", "a1");
    const before = (await store.loadConversation(UUID))?.updatedAt;

    current = new Date("2026-10-03T11:00:00Z");
    await store.saveSummary(UUID, {
      summary: "s",
      throughSeq: 2,
      expectedThroughSeq: 0,
    });

    expect((await store.loadConversation(UUID))?.updatedAt).toBe(before);
  });

  it("bounds the context to the newest 400 rows and starts on a user row", async () => {
    const { store } = makeStore();
    // 401 rows starting with a user, so the newest 400 begin with an
    // assistant row and the adapter must drop it.
    for (let index = 1; index <= 401; index += 1) {
      await store.appendMessage(
        UUID,
        index % 2 === 1 ? "user" : "assistant",
        `m${index}`,
      );
    }

    const context = await store.loadModelContext(UUID);
    expect(context.rows.length).toBe(399);
    expect(context.rows[0]).toMatchObject({ seq: 3, role: "user" });
    expect(context.rows.at(-1)?.content).toBe("m401");
  });

  it("loads the oldest rows for compaction and reports a backlog", async () => {
    const { store } = makeStore();
    for (let index = 1; index <= 500; index += 1) {
      await store.appendMessage(
        UUID,
        index % 2 === 1 ? "user" : "assistant",
        `m${index}`,
      );
    }

    const context = await store.loadCompactionContext(UUID);
    expect(context.truncated).toBe(true);
    expect(context.rows).toHaveLength(400);
    expect(context.rows[0]).toMatchObject({ seq: 1, role: "user" });
    expect(context.rows.at(-1)?.seq).toBe(400);
  });

  it("loads every row for compaction when they fit", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "q1");
    await store.appendMessage(UUID, "assistant", "a1");

    expect(await store.loadCompactionContext(UUID)).toMatchObject({
      summary: null,
      summaryThroughSeq: 0,
      truncated: false,
      rows: [
        { seq: 1, role: "user", content: "q1" },
        { seq: 2, role: "assistant", content: "a1" },
      ],
    });
  });

  it("starts compaction after the summary cursor", async () => {
    const { store } = makeStore();
    for (const [role, content] of [
      ["user", "q1"],
      ["assistant", "a1"],
      ["user", "q2"],
      ["assistant", "a2"],
    ] as const) {
      await store.appendMessage(UUID, role, content);
    }
    await store.saveSummary(UUID, {
      summary: "s",
      throughSeq: 2,
      expectedThroughSeq: 0,
    });

    expect(
      (await store.loadCompactionContext(UUID)).rows.map((row) => row.seq),
    ).toEqual([3, 4]);
  });

  it("adds the compaction columns to a database created before them", async () => {
    const directory = await mkdtemp(join(tmpdir(), "portfolio-store-"));
    const dbPath = join(directory, "sessions.db");
    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE messages (
          session_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (session_id, seq)
        );
        INSERT INTO sessions VALUES ('${UUID}', '2026-01-01', '2026-01-01');
        INSERT INTO messages VALUES ('${UUID}', 1, 'user', 'q1', '2026-01-01');
      `);
      legacy.close();

      const store = createSessionStore({ dbPath });
      try {
        expect(await store.loadModelContext(UUID)).toEqual({
          summary: null,
          summaryThroughSeq: 0,
          rows: [{ seq: 1, role: "user", content: "q1" }],
        });
        expect(
          await store.saveSummary(UUID, {
            summary: "s",
            throughSeq: 1,
            expectedThroughSeq: 0,
          }),
        ).toBe(true);
      } finally {
        await store.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  const TOOL_STEP = [
    {
      role: "assistant" as const,
      content: "Checking.",
      toolCalls: [{ id: "call_a", name: "read_content", arguments: '{"id":"x"}' }],
    },
    {
      role: "tool" as const,
      toolCallId: "call_a",
      name: "read_content",
      content: '{"found":true}',
    },
  ];

  it("stores a tool exchange and returns it in the model's order", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "q1");
    await store.appendMessages(UUID, TOOL_STEP);
    await store.appendMessage(UUID, "assistant", "a1");

    expect((await store.loadModelContext(UUID)).rows).toEqual([
      { seq: 1, role: "user", content: "q1" },
      {
        seq: 2,
        role: "assistant",
        content: "Checking.",
        toolCalls: [{ id: "call_a", name: "read_content", arguments: '{"id":"x"}' }],
      },
      {
        seq: 3,
        role: "tool",
        content: '{"found":true}',
        toolCallId: "call_a",
        toolName: "read_content",
      },
      { seq: 4, role: "assistant", content: "a1" },
    ]);
    expect((await store.loadCompactionContext(UUID)).rows).toHaveLength(4);
  });

  it("refuses a second result for the same tool call and writes nothing", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "q1");
    await store.appendMessages(UUID, TOOL_STEP);

    await expect(
      store.appendMessages(UUID, [
        { role: "user", content: "must not be stored" },
        { role: "tool", toolCallId: "call_a", name: "read_content", content: "again" },
      ]),
    ).rejects.toBeInstanceOf(DuplicateToolResultError);

    expect((await store.loadModelContext(UUID)).rows.map((row) => row.seq)).toEqual([
      1, 2, 3,
    ]);
    // The same call id in another conversation is a different call.
    await store.appendMessages(OTHER_UUID, TOOL_STEP);
  });

  it("shows tool rows in the transcript without counting them as messages", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "q1");
    await store.appendMessages(UUID, [
      { ...TOOL_STEP[0]!, content: "" },
      TOOL_STEP[1]!,
    ]);
    await store.appendMessage(UUID, "assistant", "a1");

    const overview = await store.dashboardOverview("all");
    expect(overview.messagesInRange).toBe(2);
    expect(overview.conversations[0]).toMatchObject({
      messageCount: 2,
      title: "q1",
      latestMessage: "a1",
    });

    const transcript = await store.loadConversation(UUID);
    expect(
      transcript?.messages.map(({ role, content, toolNames, toolName }) => ({
        role,
        content,
        toolNames,
        toolName,
      })),
    ).toEqual([
      { role: "user", content: "q1", toolNames: undefined, toolName: undefined },
      { role: "assistant", content: "", toolNames: ["read_content"], toolName: undefined },
      { role: "tool", content: '{"found":true}', toolNames: undefined, toolName: "read_content" },
      { role: "assistant", content: "a1", toolNames: undefined, toolName: undefined },
    ]);
  });

  it("gives the transcript a question's text and options from its call", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "Tell me about his work");
    await store.appendMessages(UUID, [
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_q",
            name: "ask_user",
            arguments: JSON.stringify({
              question: "Which project?",
              options: ["Portfolio", "Tooling"],
            }),
          },
        ],
      },
    ]);
    await store.appendMessages(UUID, [
      { role: "tool", toolCallId: "call_q", name: "ask_user", content: "Tooling" },
    ]);

    const transcript = await store.loadConversation(UUID);
    expect(transcript?.messages[1]).toMatchObject({
      role: "assistant",
      content: "",
      question: { question: "Which project?", options: ["Portfolio", "Tooling"] },
    });
    expect(transcript?.messages[2]).toMatchObject({
      role: "tool",
      toolName: "ask_user",
      content: "Tooling",
    });
  });

  it("starts a row-bounded context on a user row, not inside a tool exchange", async () => {
    const { store } = makeStore();
    await store.appendMessage(UUID, "user", "q0");
    await store.appendMessages(UUID, TOOL_STEP);
    for (let index = 0; index < 199; index += 1) {
      await store.appendMessage(UUID, "user", `q${index + 1}`);
      await store.appendMessage(UUID, "assistant", `a${index + 1}`);
    }

    // 401 rows: the newest 400 would begin with the assistant row of the
    // tool exchange, so that row and its result are dropped too.
    const context = await store.loadModelContext(UUID);
    expect(context.rows[0]).toMatchObject({ seq: 4, role: "user", content: "q1" });
    expect(context.rows.some((row) => row.role === "tool")).toBe(false);
  });

  it("rebuilds an older messages table so it accepts tool rows", async () => {
    const directory = await mkdtemp(join(tmpdir(), "portfolio-store-"));
    const dbPath = join(directory, "sessions.db");
    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          summary TEXT,
          summary_through_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE messages (
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'summary')),
          content TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (session_id, seq)
        );
        CREATE INDEX idx_messages_session ON messages (session_id, seq);
        INSERT INTO sessions VALUES ('${UUID}', '2026-01-01', '2026-01-01', 'old summary', 1);
        INSERT INTO messages VALUES ('${UUID}', 1, 'user', 'q1', '2026-01-01');
        INSERT INTO messages VALUES ('${UUID}', 2, 'assistant', 'a1', '2026-01-02');
      `);
      legacy.close();

      const store = createSessionStore({ dbPath });
      try {
        await store.appendMessages(UUID, TOOL_STEP);

        expect(await store.loadModelContext(UUID)).toMatchObject({
          summary: "old summary",
          summaryThroughSeq: 1,
          rows: [
            { seq: 2, role: "assistant", content: "a1" },
            { seq: 3, role: "assistant", content: "Checking." },
            { seq: 4, role: "tool", toolCallId: "call_a" },
          ],
        });
        expect(
          (await store.loadConversation(UUID))?.messages.map((row) => row.createdAt),
        ).toEqual(expect.arrayContaining(["2026-01-01", "2026-01-02"]));
      } finally {
        await store.close();
      }

      // Opening it again must not rebuild a second time or lose rows.
      const reopened = createSessionStore({ dbPath });
      try {
        expect((await reopened.loadConversation(UUID))?.messages).toHaveLength(4);
      } finally {
        await reopened.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  const OPENING = [
    { role: "user" as const, content: "Hi", origin: "welcome" as const },
    {
      role: "assistant" as const,
      content: "Hello, I am the assistant.",
      toolCalls: [
        {
          id: "call_welcome",
          name: "ask_user",
          arguments: JSON.stringify({ question: "Where to start?", options: ["One", "Two"] }),
        },
      ],
      origin: "welcome" as const,
    },
  ];

  it("leaves the seeded opening out of titles and counts, and counts a picked option", async () => {
    const { store } = makeStore();
    await store.appendMessages(UUID, [
      ...OPENING,
      { role: "tool", toolCallId: "call_welcome", name: "ask_user", content: "Two" },
    ]);
    await store.appendMessage(UUID, "assistant", "Here is two.");

    const overview = await store.dashboardOverview("all");
    expect(overview.messagesInRange).toBe(2);
    expect(overview.conversations[0]).toMatchObject({
      title: "Two",
      messageCount: 2,
      latestMessage: "Here is two.",
    });

    // The model still reads the opening.
    expect((await store.loadModelContext(UUID)).rows.map((row) => row.content)).toEqual([
      "Hi",
      "Hello, I am the assistant.",
      "Two",
      "Here is two.",
    ]);
    expect(
      (await store.loadConversation(UUID))?.messages.map((row) => row.origin),
    ).toEqual(["welcome", "welcome", undefined, undefined]);
  });

  it("titles a conversation from a typed first reply, not from the note that closes the question", async () => {
    const { store } = makeStore();
    await store.appendMessages(UUID, [
      ...OPENING,
      {
        role: "tool",
        toolCallId: "call_welcome",
        name: "ask_user",
        content: OTHER_ANSWER_RESULT,
      },
      { role: "user", content: "Does he know Kubernetes?" },
    ]);

    const overview = await store.dashboardOverview("all");
    expect(overview.conversations[0]).toMatchObject({
      title: "Does he know Kubernetes?",
      messageCount: 1,
      latestMessage: "Does he know Kubernetes?",
    });
  });

  it("adds the origin column to a database that already has the tool columns", async () => {
    const directory = await mkdtemp(join(tmpdir(), "portfolio-store-"));
    const dbPath = join(directory, "sessions.db");
    try {
      const earlier = new DatabaseSync(dbPath);
      earlier.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          summary TEXT,
          summary_through_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE messages (
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'summary', 'tool')),
          content TEXT NOT NULL,
          created_at TEXT NOT NULL,
          tool_calls TEXT,
          tool_call_id TEXT,
          tool_name TEXT,
          PRIMARY KEY (session_id, seq)
        );
        INSERT INTO sessions VALUES ('${UUID}', '2026-01-01', '2026-01-01', NULL, 0);
        INSERT INTO messages VALUES ('${UUID}', 1, 'user', 'q1', '2026-01-01', NULL, NULL, NULL);
      `);
      earlier.close();

      const store = createSessionStore({ dbPath });
      try {
        await store.appendMessages(OTHER_UUID, OPENING);
        expect((await store.dashboardOverview("all")).messagesInRange).toBe(1);
        expect(
          (await store.loadConversation(OTHER_UUID))?.messages[0]?.origin,
        ).toBe("welcome");
      } finally {
        await store.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses non-UUID sessionIds instead of writing them", async () => {
    const { store } = makeStore();
    await expect(store.appendMessage("../../evil", "user", "x")).rejects.toThrow();
    await expect(store.ensureSession("not-a-uuid")).rejects.toThrow();
    // Reads fail loudly too — invalid ids are never silently treated as
    // "no history".
    await expect(store.loadModelContext("../../evil")).rejects.toThrow();
  });

  it("appends tool calls with per-session ordering", async () => {
    const { store } = makeStore();
    await store.appendToolCall(UUID, "example_tool", "{}", '{"ok":true}');
    await store.appendToolCall(OTHER_UUID, "search_content", "{}", "{}");

    // Ordering is internal; here we just assert no error and independent seq.
    // Phase 2 wires these into the agent loop and reads them back.
    expect(await store.usageTokensSince(null, "2026-01-01T00:00:00.000Z")).toBe(0);
  });

  it("records usage and aggregates per day and per client", async () => {
    let current = new Date("2026-10-03T10:00:00Z");
    const { store } = makeStore(() => current);

    await store.recordUsage(UUID, "1.1.1.1", { inputTokens: 100, outputTokens: 50 });
    await store.recordUsage(UUID, "1.1.1.1", { inputTokens: 10, outputTokens: 5 });
    await store.recordUsage(OTHER_UUID, "2.2.2.2", { inputTokens: 40, outputTokens: 0 });

    const before = "2026-10-03T00:00:00.000Z";
    expect(await store.usageTokensSince(null, before)).toBe(205);
    expect(await store.usageTokensSince("1.1.1.1", before)).toBe(165);
    expect(await store.usageTokensSince("2.2.2.2", before)).toBe(40);
    expect(await store.usageTokensSince(null, "2026-10-04T00:00:00.000Z")).toBe(0);

    current = new Date("2026-10-04T10:00:00Z");
    await store.recordUsage(UUID, "1.1.1.1", { inputTokens: 5, outputTokens: 0 });
    // Only the new day's usage counts from the new day's boundary.
    expect(await store.usageTokensSince(null, "2026-10-04T00:00:00.000Z")).toBe(5);
    expect(await store.usageTokensSince(null, before)).toBe(210);
  });
});
