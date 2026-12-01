import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import {
  OTHER_ANSWER_RESULT,
  UUID_PATTERN,
  type ConversationMessage,
  type StoredToolCall,
} from "@portfolio/shared";
import { ASK_USER_TOOL_NAME } from "@portfolio/tools";

// Server-side session store backed by SQLite (node:sqlite, no dependency).
// This is the source of truth for what the model sees and for recruiter
// analytics:
//
//   sessions   one row per conversation (keyed by the client-generated UUID),
//              carrying the rolling summary and its cursor
//   messages   the full transcript, append-only — user and assistant rows,
//              and one row per tool result. An assistant row carries the
//              tool calls it made (tool_calls); a tool row carries the id of
//              the call it answers (tool_call_id). One sequence orders them
//              all, so the model can be shown exactly what happened.
//   tool_calls unused; kept only so older databases stay readable
//   usage      tokens billed per request — feeds the budget ledger and
//              survives restarts (in-memory counters could not)
//
// Compaction only adds a summary + cursor to the session row; message rows
// are never rewritten, so analytics always see complete transcripts.
export type SessionStore = {
  ensureSession(sessionId: string): Promise<void>;
  appendMessage(
    sessionId: string,
    role: "user" | "assistant",
    content: string,
  ): Promise<void>;
  // Several rows in one atomic write, in order. Used for a model step: the
  // assistant row and the results of its tool calls land together or not at
  // all, so the transcript never holds a call without its result. Rejects with
  // DuplicateToolResultError, writing nothing, when a tool row answers a call
  // that already has a result.
  appendMessages(
    sessionId: string,
    messages: readonly NewMessage[],
  ): Promise<void>;
  // Summary, cursor and the rows after the cursor, read together. The token
  // budget and turn grouping live in src/context, so both adapters return the
  // same shape.
  loadModelContext(sessionId: string): Promise<ModelContext>;
  // The same context but from the OLDEST rows after the cursor, for
  // compaction. `truncated` means more rows exist beyond the bound, so a
  // backlog is waiting to be summarized.
  loadCompactionContext(sessionId: string): Promise<CompactionContext>;
  // Compare-and-swap: the summary was built from the state at
  // expectedThroughSeq, so a moved cursor discards it.
  saveSummary(
    sessionId: string,
    input: {
      summary: string;
      throughSeq: number;
      expectedThroughSeq: number;
    },
  ): Promise<boolean>;
  dashboardOverview(range: "7d" | "30d" | "all"): Promise<DashboardOverview>;
  loadConversation(sessionId: string): Promise<StoredConversation | null>;
  appendToolCall(
    sessionId: string,
    name: string,
    inputJson: string,
    resultJson: string,
  ): Promise<void>;
  recordUsage(
    sessionId: string,
    clientKey: string,
    usage: { inputTokens: number; outputTokens: number },
  ): Promise<void>;
  usageTokensSince(clientKey: string | null, sinceIso: string): Promise<number>;
  close(): Promise<void>;
};

// Who wrote a row. 'welcome' marks the opening the app writes into a new
// conversation on the visitor's behalf (their "Hi", then the greeting and its
// starter question). Those rows are part of what the model reads, but nobody
// typed them, so titles and message counts leave them out.
export type MessageOrigin = "welcome";

export type NewMessage = ConversationMessage & {
  origin?: MessageOrigin | undefined;
};

// SQL shared by both adapters, so they agree on what counts. The fixed note
// is a constant of this app, never visitor text.
const OTHER_NOTE_SQL = `'${OTHER_ANSWER_RESULT.replace(/'/g, "''")}'`;

// A row the visitor authored: a message they typed, or the option they picked
// to answer a question. The note that they answered in their own words is not
// one; their message follows it.
export function visitorAuthoredSql(alias = ""): string {
  const column = alias ? `${alias}.` : "";
  return (
    `((${column}role = 'user' AND ${column}origin IS NULL) OR ` +
    `(${column}role = 'tool' AND ${column}tool_name = 'ask_user' ` +
    `AND ${column}content <> ${OTHER_NOTE_SQL}))`
  );
}

// A row a person would call a message: what the visitor authored, plus
// assistant text. Tool lookups, empty assistant rows and the seeded opening
// are left out.
export function countedMessageSql(alias = ""): string {
  const column = alias ? `${alias}.` : "";
  return (
    `(${visitorAuthoredSql(alias)} OR ` +
    `(${column}role = 'assistant' AND ${column}content <> '' ` +
    `AND ${column}origin IS NULL))`
  );
}

// Thrown by appendMessages when a row would be a second result for a tool
// call that already has one. Nothing from that write is stored. It is how two
// requests answering the same question are told apart: the first wins.
export class DuplicateToolResultError extends Error {
  constructor() {
    super("That tool call already has a result");
    this.name = "DuplicateToolResultError";
  }
}

export type ModelContextRow = {
  seq: number;
  role: "user" | "assistant" | "tool";
  content: string;
  // Assistant rows only: the tool calls made in that response.
  toolCalls?: StoredToolCall[];
  // Tool rows only: the call this result answers, and the tool's name.
  toolCallId?: string;
  toolName?: string;
};

type StoredRow = {
  seq: number | string | null;
  role: string | null;
  content: string | null;
  tool_calls?: string | null;
  tool_call_id?: string | null;
  tool_name?: string | null;
};

function parseToolCalls(raw: string | null | undefined): StoredToolCall[] {
  if (!raw) {
    return [];
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) {
      return [];
    }
    return value.filter(
      (call): call is StoredToolCall =>
        typeof call === "object" &&
        call !== null &&
        typeof (call as StoredToolCall).id === "string" &&
        typeof (call as StoredToolCall).name === "string" &&
        typeof (call as StoredToolCall).arguments === "string",
    );
  } catch {
    // A row that cannot be parsed is treated as having no calls; the history
    // repair then drops any results that were paired with it.
    return [];
  }
}

// Shared by both adapters so they return the same row shape.
export function toModelContextRow(row: StoredRow): ModelContextRow {
  const base = { seq: Number(row.seq), content: row.content ?? "" };

  if (row.role === "tool") {
    return {
      ...base,
      role: "tool",
      toolCallId: row.tool_call_id ?? "",
      toolName: row.tool_name ?? "",
    };
  }
  if (row.role === "assistant") {
    const toolCalls = parseToolCalls(row.tool_calls);
    return {
      ...base,
      role: "assistant",
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    };
  }
  return { ...base, role: "user" };
}

// The column values for one new row, in the order both adapters insert them.
export function toStoredColumns(message: NewMessage): {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls: string | null;
  toolCallId: string | null;
  toolName: string | null;
  origin: MessageOrigin | null;
} {
  const origin = message.origin ?? null;
  if (message.role === "tool") {
    return {
      role: "tool",
      content: message.content,
      toolCalls: null,
      toolCallId: message.toolCallId,
      toolName: message.name,
      origin,
    };
  }
  return {
    role: message.role,
    content: message.content,
    origin,
    toolCalls:
      message.role === "assistant" &&
      message.toolCalls &&
      message.toolCalls.length > 0
        ? JSON.stringify(message.toolCalls)
        : null,
    toolCallId: null,
    toolName: null,
  };
}

// A context cut by the row bound must start on a user row: a leading
// assistant or tool row would be the tail of a turn whose start was cut.
export function dropPartialLeadingTurn(
  rows: readonly ModelContextRow[],
): ModelContextRow[] {
  let start = 0;
  while (start < rows.length && rows[start]!.role !== "user") {
    start += 1;
  }
  return rows.slice(start);
}

export type ModelContext = {
  summary: string | null;
  summaryThroughSeq: number;
  rows: ModelContextRow[];
};

export type CompactionContext = ModelContext & {
  // True when more rows exist after the returned bound.
  truncated: boolean;
};

// Safety bound on how many rows one load can return. It only matters when
// compaction has not run for a long time; the token window trims further.
const CONTEXT_ROW_LIMIT = 400;

export type ConversationSummary = {
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  title: string;
  latestMessage: string;
};

export type StoredConversation = {
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  messages: Array<{
    seq: number;
    role: "user" | "assistant" | "summary" | "tool";
    content: string;
    createdAt: string;
    // Assistant rows: names of the tools called in that response.
    toolNames?: string[];
    // Assistant rows that asked a clarifying question: its text lives in the
    // call, not in `content`.
    question?: { question: string; options: string[] };
    // Set on rows the app wrote on the visitor's behalf.
    origin?: MessageOrigin;
    // Tool rows: the tool that produced this result.
    toolName?: string;
  }>;
};

function parseQuestion(
  call: StoredToolCall,
): { question: string; options: string[] } | null {
  try {
    const input = JSON.parse(call.arguments) as {
      question?: unknown;
      options?: unknown;
    };
    if (typeof input.question !== "string" || !Array.isArray(input.options)) {
      return null;
    }
    return {
      question: input.question,
      options: input.options.filter(
        (option): option is string => typeof option === "string",
      ),
    };
  } catch {
    return null;
  }
}

export function toStoredConversationMessage(row: {
  seq: number | string;
  role: string;
  content: string;
  created_at: string;
  tool_calls?: string | null;
  tool_name?: string | null;
  origin?: string | null;
}): StoredConversation["messages"][number] {
  const base = {
    seq: Number(row.seq),
    content: row.content,
    createdAt: row.created_at,
    ...(row.origin === "welcome" ? { origin: "welcome" as const } : {}),
  };
  if (row.role === "tool") {
    return { ...base, role: "tool", toolName: row.tool_name ?? "" };
  }
  if (row.role === "assistant") {
    const toolCalls = parseToolCalls(row.tool_calls);
    const toolNames = toolCalls.map((call) => call.name);
    const question = toolCalls
      .filter((call) => call.name === ASK_USER_TOOL_NAME)
      .map(parseQuestion)
      .find((parsed) => parsed !== null);
    return {
      ...base,
      role: "assistant",
      ...(toolNames.length > 0 ? { toolNames } : {}),
      ...(question ? { question } : {}),
    };
  }
  return { ...base, role: row.role === "summary" ? "summary" : "user" };
}

export type DashboardOverview = {
  totalConversations: number;
  activeConversations: number;
  messagesInRange: number;
  conversations: ConversationSummary[];
};

export function createSessionStore({
  dbPath,
  now = () => new Date(),
}: {
  dbPath: string;
  now?: () => Date;
}): SessionStore {
  const dir = dirname(dbPath);
  if (dir !== "." && dir !== ":memory:") {
    mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id                 TEXT PRIMARY KEY,
      created_at         TEXT NOT NULL,
      updated_at         TEXT NOT NULL,
      summary            TEXT,
      summary_through_seq INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS messages (
      session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      seq          INTEGER NOT NULL,
      role         TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'summary', 'tool')),
      content      TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      tool_calls   TEXT,
      tool_call_id TEXT,
      tool_name    TEXT,
      origin       TEXT,
      PRIMARY KEY (session_id, seq)
    );

    CREATE TABLE IF NOT EXISTS tool_calls (
      session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      seq         INTEGER NOT NULL,
      name        TEXT NOT NULL,
      input_json  TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      PRIMARY KEY (session_id, seq)
    );

    -- No foreign key on purpose: usage rows must survive session deletion
    -- (retention), because they are the budget ledger's source of truth.
    CREATE TABLE IF NOT EXISTS usage (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id    TEXT NOT NULL,
      client_key    TEXT NOT NULL,
      input_tokens  INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      created_at    TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tool_calls_session ON tool_calls (session_id, seq);
    CREATE INDEX IF NOT EXISTS idx_usage_day ON usage (created_at);
    CREATE INDEX IF NOT EXISTS idx_usage_client_day ON usage (client_key, created_at);
  `);

  // Databases created before tool rows were stored have a messages table
  // whose role check rejects them and that lacks the tool columns. SQLite
  // cannot alter a check constraint, so the table is rebuilt once.
  const messageColumns = db.prepare("PRAGMA table_info(messages)").all() as Array<{
    name: string;
  }>;
  if (!messageColumns.some((column) => column.name === "tool_call_id")) {
    db.exec(`
      BEGIN;
      CREATE TABLE messages_rebuilt (
        session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq          INTEGER NOT NULL,
        role         TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'summary', 'tool')),
        content      TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        tool_calls   TEXT,
        tool_call_id TEXT,
        tool_name    TEXT,
        origin       TEXT,
        PRIMARY KEY (session_id, seq)
      );
      INSERT INTO messages_rebuilt (session_id, seq, role, content, created_at)
        SELECT session_id, seq, role, content, created_at FROM messages;
      DROP TABLE messages;
      ALTER TABLE messages_rebuilt RENAME TO messages;
      COMMIT;
    `);
  } else if (!messageColumns.some((column) => column.name === "origin")) {
    // A table that already has the tool columns only needs the newer one.
    db.exec("ALTER TABLE messages ADD COLUMN origin TEXT");
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_messages_session ON messages (session_id, seq);
    -- One result per tool call. Two requests answering the same call cannot
    -- both be stored, which would make the history invalid for the provider.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_tool_result
      ON messages (session_id, tool_call_id) WHERE role = 'tool';
  `);

  // Databases created before compaction existed need the two columns added.
  // SQLite has no `ADD COLUMN IF NOT EXISTS`, so check first.
  const sessionColumns = db.prepare("PRAGMA table_info(sessions)").all() as Array<{
    name: string;
  }>;
  const sessionColumnNames = new Set(sessionColumns.map((column) => column.name));
  if (!sessionColumnNames.has("summary")) {
    db.exec("ALTER TABLE sessions ADD COLUMN summary TEXT");
  }
  if (!sessionColumnNames.has("summary_through_seq")) {
    db.exec(
      "ALTER TABLE sessions ADD COLUMN summary_through_seq INTEGER NOT NULL DEFAULT 0",
    );
  }

  function assertSessionId(sessionId: string): void {
    // sessionId arrives from the client and is used as a database key. The
    // request schema enforces UUIDs; this guard is defense in depth for any
    // future caller that forgets.
    if (!UUID_PATTERN.test(sessionId)) {
      throw new Error("sessionId must be a UUID");
    }
  }

  const ensureSessionStmt = db.prepare(
    "INSERT INTO sessions (id, created_at, updated_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at",
  );
  const nextSeqStmt = db.prepare(
    "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM messages WHERE session_id = ?",
  );
  const appendMessageStmt = db.prepare(
    "INSERT INTO messages " +
      "(session_id, seq, role, content, created_at, tool_calls, tool_call_id, tool_name, origin) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const contextStmt = db.prepare(
    "SELECT s.summary AS summary, s.summary_through_seq AS summary_through_seq, " +
      "m.seq AS seq, m.role AS role, m.content AS content, " +
      "m.tool_calls AS tool_calls, m.tool_call_id AS tool_call_id, " +
      "m.tool_name AS tool_name " +
      "FROM sessions s " +
      "LEFT JOIN messages m " +
      "  ON m.session_id = s.id " +
      " AND m.seq > s.summary_through_seq " +
      " AND m.role IN ('user', 'assistant', 'tool') " +
      "WHERE s.id = ? " +
      "ORDER BY m.seq DESC " +
      "LIMIT ?",
  );
  const saveSummaryStmt = db.prepare(
    "UPDATE sessions SET summary = ?, summary_through_seq = ? " +
      "WHERE id = ? AND summary_through_seq = ? AND ? > ?",
  );
  const compactionContextStmt = db.prepare(
    "SELECT s.summary AS summary, s.summary_through_seq AS summary_through_seq, " +
      "m.seq AS seq, m.role AS role, m.content AS content, " +
      "m.tool_calls AS tool_calls, m.tool_call_id AS tool_call_id, " +
      "m.tool_name AS tool_name " +
      "FROM sessions s " +
      "LEFT JOIN messages m " +
      "  ON m.session_id = s.id " +
      " AND m.seq > s.summary_through_seq " +
      " AND m.role IN ('user', 'assistant', 'tool') " +
      "WHERE s.id = ? " +
      "ORDER BY m.seq ASC " +
      "LIMIT ?",
  );
  const nextToolSeqStmt = db.prepare(
    "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM tool_calls WHERE session_id = ?",
  );
  const appendToolCallStmt = db.prepare(
    "INSERT INTO tool_calls (session_id, seq, name, input_json, result_json, created_at) " +
      "VALUES (?, ?, ?, ?, ?, ?)",
  );
  const recordUsageStmt = db.prepare(
    "INSERT INTO usage (session_id, client_key, input_tokens, output_tokens, created_at) " +
      "VALUES (?, ?, ?, ?, ?)",
  );
  const usageSinceStmt = db.prepare(
    "SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM usage " +
      "WHERE created_at >= ?",
  );
  const usageSinceForClientStmt = db.prepare(
    "SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM usage " +
      "WHERE created_at >= ? AND client_key = ?",
  );
  const totalConversationsStmt = db.prepare(
    "SELECT COUNT(*) AS count FROM sessions",
  );
  const countActiveConversationsStmt = db.prepare(
    "SELECT COUNT(*) AS count FROM sessions WHERE updated_at >= ?",
  );
  const countMessagesStmt = db.prepare(
    `SELECT COUNT(*) AS count FROM messages WHERE ${countedMessageSql()}`,
  );
  const countMessagesSinceStmt = db.prepare(
    `SELECT COUNT(*) AS count FROM messages WHERE ${countedMessageSql()} AND created_at >= ?`,
  );
  const conversationSummariesAllStmt = db.prepare(`
    SELECT s.id, s.created_at, s.updated_at,
      COUNT(CASE WHEN ${countedMessageSql("m")} THEN 1 END) AS message_count,
      (SELECT content FROM messages WHERE session_id = s.id AND ${visitorAuthoredSql()} ORDER BY seq ASC LIMIT 1) AS title,
      (SELECT content FROM messages WHERE session_id = s.id AND ${countedMessageSql()} ORDER BY seq DESC LIMIT 1) AS latest_message
    FROM sessions s
    LEFT JOIN messages m ON m.session_id = s.id
    GROUP BY s.id
    ORDER BY s.updated_at DESC
    LIMIT ?
  `);
  const conversationSummariesSinceStmt = db.prepare(`
    SELECT s.id, s.created_at, s.updated_at,
      COUNT(CASE WHEN ${countedMessageSql("m")} THEN 1 END) AS message_count,
      (SELECT content FROM messages WHERE session_id = s.id AND ${visitorAuthoredSql()} ORDER BY seq ASC LIMIT 1) AS title,
      (SELECT content FROM messages WHERE session_id = s.id AND ${countedMessageSql()} ORDER BY seq DESC LIMIT 1) AS latest_message
    FROM sessions s
    LEFT JOIN messages m ON m.session_id = s.id
    WHERE s.updated_at >= ?
    GROUP BY s.id
    ORDER BY s.updated_at DESC
    LIMIT ?
  `);
  const conversationMessagesStmt = db.prepare(
    "SELECT seq, role, content, created_at, tool_calls, tool_name, origin FROM messages WHERE session_id = ? ORDER BY seq ASC",
  );

  function nextSeq(stmt: StatementSync, sessionId: string): number {
    return (stmt.get(sessionId) as { next: number } | undefined)?.next ?? 1;
  }

  // node:sqlite is synchronous, so nothing else runs between BEGIN and COMMIT.
  function insertMessages(
    sessionId: string,
    messages: readonly NewMessage[],
  ): void {
    assertSessionId(sessionId);
    if (messages.length === 0) {
      return;
    }

    db.exec("BEGIN");
    try {
      const timestamp = now().toISOString();
      ensureSessionStmt.run(sessionId, timestamp, timestamp);
      let seq = nextSeq(nextSeqStmt, sessionId);
      for (const message of messages) {
        const columns = toStoredColumns(message);
        appendMessageStmt.run(
          sessionId,
          seq,
          columns.role,
          columns.content,
          timestamp,
          columns.toolCalls,
          columns.toolCallId,
          columns.toolName,
          columns.origin,
        );
        seq += 1;
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      if (
        error instanceof Error &&
        /UNIQUE constraint failed/i.test(error.message) &&
        /tool_call_id/.test(error.message)
      ) {
        throw new DuplicateToolResultError();
      }
      throw error;
    }
  }

  function rangeStart(range: "7d" | "30d" | "all"): string | null {
    if (range === "all") {
      return null;
    }
    const days = range === "7d" ? 7 : 30;
    return new Date(now().getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  }

  function summariesFromRows(rows: unknown): ConversationSummary[] {
    return (rows as Array<{
      id: string;
      created_at: string;
      updated_at: string;
      message_count: number;
      title: string | null;
      latest_message: string | null;
    }>).map((row) => ({
      sessionId: row.id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: row.message_count,
      title: row.title ?? "Conversation",
      latestMessage: row.latest_message ?? "",
    }));
  }

  return {
    async ensureSession(sessionId) {
      assertSessionId(sessionId);
      ensureSessionStmt.run(sessionId, now().toISOString(), now().toISOString());
    },

    async appendMessage(sessionId, role, content) {
      insertMessages(sessionId, [{ role, content }]);
    },

    async appendMessages(sessionId, messages) {
      insertMessages(sessionId, messages);
    },

    async loadModelContext(sessionId) {
      assertSessionId(sessionId);
      const rows = contextStmt.all(sessionId, CONTEXT_ROW_LIMIT + 1) as Array<{
        summary: string | null;
        summary_through_seq: number | null;
        seq: number | null;
        role: string | null;
        content: string | null;
        tool_calls: string | null;
        tool_call_id: string | null;
        tool_name: string | null;
      }>;
      if (rows.length === 0) {
        return { summary: null, summaryThroughSeq: 0, rows: [] };
      }

      let messages = rows
        .filter((row) => row.seq !== null && row.role !== null)
        .map(toModelContextRow)
        .reverse();

      // The query returns the newest rows first. If the safety bound cut the
      // history, drop the oldest of those rows and a partial leading turn so
      // the window starts on a user row.
      if (messages.length > CONTEXT_ROW_LIMIT) {
        messages = dropPartialLeadingTurn(
          messages.slice(messages.length - CONTEXT_ROW_LIMIT),
        );
      }

      return {
        summary: rows[0]?.summary ?? null,
        summaryThroughSeq: Number(rows[0]?.summary_through_seq ?? 0),
        rows: messages,
      };
    },

    async loadCompactionContext(sessionId) {
      assertSessionId(sessionId);
      const rows = compactionContextStmt.all(
        sessionId,
        CONTEXT_ROW_LIMIT + 1,
      ) as Array<{
        summary: string | null;
        summary_through_seq: number | null;
        seq: number | null;
        role: string | null;
        content: string | null;
        tool_calls: string | null;
        tool_call_id: string | null;
        tool_name: string | null;
      }>;
      if (rows.length === 0) {
        return {
          summary: null,
          summaryThroughSeq: 0,
          rows: [],
          truncated: false,
        };
      }

      // Oldest first. One extra row tells us whether more are waiting.
      const messages = rows
        .filter((row) => row.seq !== null && row.role !== null)
        .map(toModelContextRow);
      const truncated = messages.length > CONTEXT_ROW_LIMIT;

      return {
        summary: rows[0]?.summary ?? null,
        summaryThroughSeq: Number(rows[0]?.summary_through_seq ?? 0),
        rows: truncated ? messages.slice(0, CONTEXT_ROW_LIMIT) : messages,
        truncated,
      };
    },

    async saveSummary(sessionId, input) {
      assertSessionId(sessionId);
      const result = saveSummaryStmt.run(
        input.summary,
        input.throughSeq,
        sessionId,
        input.expectedThroughSeq,
        input.throughSeq,
        input.expectedThroughSeq,
      );
      // The UPDATE does not touch updated_at: the admin dashboard reads it as
      // conversation activity, and compaction is not activity.
      return Number(result.changes) === 1;
    },

    async dashboardOverview(range) {
      const since = rangeStart(range);
      const totalConversations = (totalConversationsStmt.get() as { count: number }).count;
      const activeConversations = since
        ? (countActiveConversationsStmt.get(since) as { count: number }).count
        : totalConversations;
      const messagesInRange = since
        ? (countMessagesSinceStmt.get(since) as { count: number }).count
        : (countMessagesStmt.get() as { count: number }).count;
      const rows = since
        ? conversationSummariesSinceStmt.all(since, 100)
        : conversationSummariesAllStmt.all(100);

      return {
        totalConversations,
        activeConversations,
        messagesInRange,
        conversations: summariesFromRows(rows),
      };
    },

    async loadConversation(sessionId) {
      assertSessionId(sessionId);
      const rows = conversationMessagesStmt.all(sessionId) as Array<{
        seq: number;
        role: string;
        content: string;
        created_at: string;
        tool_calls: string | null;
        tool_name: string | null;
        origin: string | null;
      }>;
      if (rows.length === 0) {
        return null;
      }
      const session = db
        .prepare("SELECT created_at, updated_at FROM sessions WHERE id = ?")
        .get(sessionId) as { created_at: string; updated_at: string } | undefined;
      if (!session) {
        return null;
      }
      return {
        sessionId,
        createdAt: session.created_at,
        updatedAt: session.updated_at,
        messages: rows.map(toStoredConversationMessage),
      };
    },

    async appendToolCall(sessionId, name, inputJson, resultJson) {
      assertSessionId(sessionId);
      ensureSessionStmt.run(sessionId, now().toISOString(), now().toISOString());
      appendToolCallStmt.run(
        sessionId,
        nextSeq(nextToolSeqStmt, sessionId),
        name,
        inputJson,
        resultJson,
        now().toISOString(),
      );
    },

    async recordUsage(sessionId, clientKey, usage) {
      recordUsageStmt.run(
        sessionId,
        clientKey,
        usage.inputTokens,
        usage.outputTokens,
        now().toISOString(),
      );
    },

    async usageTokensSince(clientKey, sinceIso) {
      const row = clientKey
        ? (usageSinceForClientStmt.get(sinceIso, clientKey) as { tokens: number } | undefined)
        : (usageSinceStmt.get(sinceIso) as { tokens: number } | undefined);
      return row?.tokens ?? 0;
    },

    async close() {
      db.close();
    },
  };
}
