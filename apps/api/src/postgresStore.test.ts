import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPostgresSessionStore } from "./postgresStore.js";
import { OTHER_ANSWER_RESULT } from "@portfolio/shared";
import { DuplicateToolResultError } from "./sessionStore.js";
import { migratePostgres } from "./postgresMigrations.js";
import { Client } from "pg";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const SESSION_ID = "7c9e6679-742f-40de-944b-e07fc1f90ae7";
const OTHER_SESSION_ID = "3f2a1c9b-8d4e-4b7a-9c1d-2e5f6a7b8c9d";

describe.skipIf(!DATABASE_URL)("Postgres SessionStore integration", () => {
  beforeAll(async () => {
    await migratePostgres(DATABASE_URL!);
  }, 30_000);

  beforeEach(async () => {
    const client = new Client({
      connectionString: DATABASE_URL,
      ssl: ["localhost", "127.0.0.1", "::1"].includes(new URL(DATABASE_URL!).hostname)
        ? false
        : { rejectUnauthorized: true },
    });
    await client.connect();
    await client.query("TRUNCATE usage, tool_calls, messages, sessions RESTART IDENTITY CASCADE");
    await client.end();
  }, 30_000);

  it("persists ordered conversation history and dashboard summaries", async () => {
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      await store.appendMessage(SESSION_ID, "user", "What did you build?");
      await store.appendMessage(SESSION_ID, "assistant", "An AI-powered portfolio.");
      await store.appendMessage(OTHER_SESSION_ID, "user", "Second visitor");

      expect((await store.loadModelContext(SESSION_ID)).rows).toEqual([
        { seq: 1, role: "user", content: "What did you build?" },
        { seq: 2, role: "assistant", content: "An AI-powered portfolio." },
      ]);
      expect(await store.dashboardOverview("all")).toMatchObject({
        totalConversations: 2,
        activeConversations: 2,
        messagesInRange: 3,
      });
      expect(await store.loadConversation(SESSION_ID)).toMatchObject({
        sessionId: SESSION_ID,
        messages: [{ content: "What did you build?" }, { content: "An AI-powered portfolio." }],
      });
    } finally {
      await store.close();
    }
  }, 30_000);

  it("allocates ordered per-session sequence values for concurrent appends", async () => {
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      await Promise.all(
        Array.from({ length: 30 }, (_, index) =>
          store.appendMessage(SESSION_ID, "user", `message-${index}`),
        ),
      );
      const conversation = await store.loadConversation(SESSION_ID);
      expect(conversation?.messages).toHaveLength(30);
      expect(conversation?.messages.map((message) => message.seq)).toEqual(
        Array.from({ length: 30 }, (_, index) => index + 1),
      );
    } finally {
      await store.close();
    }
  }, 30_000);

  it("aggregates recorded token usage globally and per client", async () => {
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      await store.recordUsage(SESSION_ID, "192.0.2.1", { inputTokens: 100, outputTokens: 25 });
      await store.recordUsage(OTHER_SESSION_ID, "192.0.2.2", { inputTokens: 50, outputTokens: 5 });
      const since = new Date(Date.now() - 60_000).toISOString();
      expect(await store.usageTokensSince(null, since)).toBe(180);
      expect(await store.usageTokensSince("192.0.2.1", since)).toBe(125);
    } finally {
      await store.close();
    }
  });

  it("loads the oldest rows for compaction and reports a backlog", async () => {
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      for (let index = 1; index <= 401; index += 1) {
        await store.appendMessage(
          SESSION_ID,
          index % 2 === 1 ? "user" : "assistant",
          `m${index}`,
        );
      }

      const context = await store.loadCompactionContext(SESSION_ID);
      expect(context.truncated).toBe(true);
      expect(context.rows).toHaveLength(400);
      expect(context.rows[0]).toMatchObject({ seq: 1, role: "user" });
      expect(context.rows.at(-1)?.seq).toBe(400);
    } finally {
      await store.close();
    }
  }, 30_000);

  it("returns the summary, the cursor and only the rows after it", async () => {
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      await store.appendMessage(SESSION_ID, "user", "q1");
      await store.appendMessage(SESSION_ID, "assistant", "a1");
      await store.appendMessage(SESSION_ID, "user", "q2");
      await store.appendMessage(SESSION_ID, "assistant", "a2");

      expect(
        await store.saveSummary(SESSION_ID, {
          summary: "Earlier: q1 and a1",
          throughSeq: 2,
          expectedThroughSeq: 0,
        }),
      ).toBe(true);

      expect(await store.loadModelContext(SESSION_ID)).toEqual({
        summary: "Earlier: q1 and a1",
        summaryThroughSeq: 2,
        rows: [
          { seq: 3, role: "user", content: "q2" },
          { seq: 4, role: "assistant", content: "a2" },
        ],
      });
      expect(
        (await store.loadCompactionContext(SESSION_ID)).rows.map((row) => row.seq),
      ).toEqual([3, 4]);

      // A stale writer must not move the cursor or replace the summary.
      expect(
        await store.saveSummary(SESSION_ID, {
          summary: "stale",
          throughSeq: 2,
          expectedThroughSeq: 0,
        }),
      ).toBe(false);
      expect((await store.loadModelContext(SESSION_ID)).summary).toBe(
        "Earlier: q1 and a1",
      );
    } finally {
      await store.close();
    }
  }, 30_000);

  it("returns a summary with no later rows and an empty unknown context", async () => {
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      await store.appendMessage(SESSION_ID, "user", "q1");
      await store.appendMessage(SESSION_ID, "assistant", "a1");
      await store.saveSummary(SESSION_ID, {
        summary: "all of it",
        throughSeq: 2,
        expectedThroughSeq: 0,
      });

      expect(await store.loadModelContext(SESSION_ID)).toEqual({
        summary: "all of it",
        summaryThroughSeq: 2,
        rows: [],
      });
      expect(await store.loadModelContext(OTHER_SESSION_ID)).toEqual({
        summary: null,
        summaryThroughSeq: 0,
        rows: [],
      });
    } finally {
      await store.close();
    }
  }, 30_000);

  it("does not change updated_at when saving a summary", async () => {
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      await store.appendMessage(SESSION_ID, "user", "q1");
      await store.appendMessage(SESSION_ID, "assistant", "a1");
      const before = (await store.loadConversation(SESSION_ID))?.updatedAt;

      await new Promise((resolve) => setTimeout(resolve, 5));
      await store.saveSummary(SESSION_ID, {
        summary: "s",
        throughSeq: 2,
        expectedThroughSeq: 0,
      });

      expect((await store.loadConversation(SESSION_ID))?.updatedAt).toBe(before);
    } finally {
      await store.close();
    }
  }, 30_000);

  it("bounds the context to the newest 400 rows and starts on a user row", async () => {
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      for (let index = 1; index <= 401; index += 1) {
        await store.appendMessage(
          SESSION_ID,
          index % 2 === 1 ? "user" : "assistant",
          `m${index}`,
        );
      }

      const context = await store.loadModelContext(SESSION_ID);
      expect(context.rows).toHaveLength(399);
      expect(context.rows[0]).toMatchObject({ seq: 3, role: "user" });
      expect(context.rows.at(-1)?.content).toBe("m401");
    } finally {
      await store.close();
    }
  }, 60_000);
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
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      await store.appendMessage(SESSION_ID, "user", "q1");
      await store.appendMessages(SESSION_ID, TOOL_STEP);
      await store.appendMessage(SESSION_ID, "assistant", "a1");

      expect((await store.loadModelContext(SESSION_ID)).rows).toEqual([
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
      expect((await store.loadCompactionContext(SESSION_ID)).rows).toHaveLength(4);

      const overview = await store.dashboardOverview("all");
      expect(overview.messagesInRange).toBe(3);
      const transcript = await store.loadConversation(SESSION_ID);
      expect(transcript?.messages[1]).toMatchObject({
        role: "assistant",
        toolNames: ["read_content"],
      });
      expect(transcript?.messages[2]).toMatchObject({
        role: "tool",
        toolName: "read_content",
      });
    } finally {
      await store.close();
    }
  }, 30_000);

  it("refuses a second result for the same tool call and writes nothing", async () => {
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      await store.appendMessage(SESSION_ID, "user", "q1");
      await store.appendMessages(SESSION_ID, TOOL_STEP);

      await expect(
        store.appendMessages(SESSION_ID, [
          { role: "user", content: "must not be stored" },
          { role: "tool", toolCallId: "call_a", name: "read_content", content: "again" },
        ]),
      ).rejects.toBeInstanceOf(DuplicateToolResultError);

      expect(
        (await store.loadModelContext(SESSION_ID)).rows.map((row) => row.seq),
      ).toEqual([1, 2, 3]);

      // The rejected write must not have used up sequence numbers.
      await store.appendMessage(SESSION_ID, "assistant", "a1");
      expect(
        (await store.loadModelContext(SESSION_ID)).rows.at(-1),
      ).toMatchObject({ seq: 4, content: "a1" });

      // The same call id in another conversation is a different call.
      await store.appendMessages(OTHER_SESSION_ID, TOOL_STEP);
    } finally {
      await store.close();
    }
  }, 30_000);

  it("leaves the seeded opening out of titles and counts, and counts a picked option", async () => {
    const store = createPostgresSessionStore({ connectionString: DATABASE_URL! });
    try {
      await store.appendMessages(SESSION_ID, [
        { role: "user", content: "Hi", origin: "welcome" },
        {
          role: "assistant",
          content: "Hello, I am the assistant.",
          toolCalls: [{ id: "call_welcome", name: "ask_user", arguments: "{}" }],
          origin: "welcome",
        },
        { role: "tool", toolCallId: "call_welcome", name: "ask_user", content: "Two" },
      ]);
      await store.appendMessage(SESSION_ID, "assistant", "Here is two.");
      await store.appendMessages(OTHER_SESSION_ID, [
        { role: "user", content: "Hi", origin: "welcome" },
        {
          role: "assistant",
          content: "Hello, I am the assistant.",
          toolCalls: [{ id: "call_welcome", name: "ask_user", arguments: "{}" }],
          origin: "welcome",
        },
        {
          role: "tool",
          toolCallId: "call_welcome",
          name: "ask_user",
          content: OTHER_ANSWER_RESULT,
        },
        { role: "user", content: "Does he know Kubernetes?" },
      ]);

      const overview = await store.dashboardOverview("all");
      expect(overview.messagesInRange).toBe(3);
      const bySession = new Map(
        overview.conversations.map((entry) => [entry.sessionId, entry]),
      );
      expect(bySession.get(SESSION_ID)).toMatchObject({
        title: "Two",
        messageCount: 2,
        latestMessage: "Here is two.",
      });
      expect(bySession.get(OTHER_SESSION_ID)).toMatchObject({
        title: "Does he know Kubernetes?",
        messageCount: 1,
      });
      expect(
        (await store.loadConversation(SESSION_ID))?.messages.map((row) => row.origin),
      ).toEqual(["welcome", "welcome", undefined, undefined]);
      expect(
        (await store.loadModelContext(SESSION_ID)).rows.map((row) => row.content),
      ).toEqual(["Hi", "Hello, I am the assistant.", "Two", "Here is two."]);
    } finally {
      await store.close();
    }
  }, 30_000);
});

