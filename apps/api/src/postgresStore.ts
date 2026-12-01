import { Pool } from "pg";
import { UUID_PATTERN } from "@portfolio/shared";
import {
  countedMessageSql,
  DuplicateToolResultError,
  dropPartialLeadingTurn,
  toModelContextRow,
  toStoredColumns,
  toStoredConversationMessage,
  visitorAuthoredSql,
  type ConversationSummary,
  type DashboardOverview,
  type NewMessage,
  type SessionStore,
  type StoredConversation,
} from "./sessionStore.js";

// Matches the SQLite adapter's safety bound.
const CONTEXT_ROW_LIMIT = 400;

type QueryRow = {
  id?: string;
  session_id?: string;
  seq?: string | number;
  role?: string;
  content?: string;
  tool_calls?: string | null;
  tool_call_id?: string | null;
  tool_name?: string | null;
  origin?: string | null;
  created_at?: string;
  updated_at?: string;
  summary?: string | null;
  summary_through_seq?: string | number;
  message_count?: string | number;
  title?: string | null;
  latest_message?: string | null;
  count?: string | number;
  tokens?: string | number;
};

function numberValue(value: string | number | undefined): number {
  return Number(value ?? 0);
}

function assertSessionId(sessionId: string): void {
  if (!UUID_PATTERN.test(sessionId)) {
    throw new Error("sessionId must be a UUID");
  }
}

function sslFor(connectionString: string) {
  const { hostname } = new URL(connectionString);
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1"
    ? false
    : { rejectUnauthorized: true };
}

export function createPostgresSessionStore({
  connectionString,
  maxConnections = 4,
  now = () => new Date(),
}: {
  connectionString: string;
  maxConnections?: number;
  now?: () => Date;
}): SessionStore {
  const pool = new Pool({
    connectionString,
    max: maxConnections,
    ssl: sslFor(connectionString),
    application_name: "matheus-portfolio-api",
  });

  async function ensureSessionRow(sessionId: string): Promise<void> {
    assertSessionId(sessionId);
    const timestamp = now().toISOString();
    await pool.query(
      `INSERT INTO sessions (id, created_at, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at`,
      [sessionId, timestamp, timestamp],
    );
  }

  function rangeStart(range: "7d" | "30d" | "all"): string | null {
    if (range === "all") return null;
    const days = range === "7d" ? 7 : 30;
    return new Date(now().getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  }

  async function loadSummaries(since: string | null): Promise<ConversationSummary[]> {
    const query = `
      SELECT s.id, s.created_at, s.updated_at,
        COUNT(m.seq) FILTER (WHERE ${countedMessageSql("m")}) AS message_count,
        (SELECT content FROM messages WHERE session_id = s.id AND ${visitorAuthoredSql()}
          ORDER BY seq ASC LIMIT 1) AS title,
        (SELECT content FROM messages WHERE session_id = s.id AND ${countedMessageSql()}
          ORDER BY seq DESC LIMIT 1) AS latest_message
      FROM sessions s
      LEFT JOIN messages m ON m.session_id = s.id
      ${since ? "WHERE s.updated_at >= $1" : ""}
      GROUP BY s.id
      ORDER BY s.updated_at DESC
      LIMIT ${since ? "$2" : "$1"}`;
    const { rows } = await pool.query<QueryRow>(query, since ? [since, 100] : [100]);
    return rows.map((row) => ({
      sessionId: row.id!,
      createdAt: row.created_at!,
      updatedAt: row.updated_at!,
      messageCount: numberValue(row.message_count),
      title: row.title ?? "Conversation",
      latestMessage: row.latest_message ?? "",
    }));
  }

  // One statement, so the rows land together or not at all: the sequence
  // range is reserved on the session row and every message is inserted from
  // it in order. A rejected insert (a second result for one tool call) rolls
  // the reservation back with it.
  async function insertMessages(
    sessionId: string,
    messages: readonly NewMessage[],
  ): Promise<void> {
    assertSessionId(sessionId);
    if (messages.length === 0) {
      return;
    }

    const timestamp = now().toISOString();
    const columns = messages.map(toStoredColumns);
    try {
      await runInsert(sessionId, timestamp, columns);
    } catch (error) {
      const violation = error as { code?: string; constraint?: string };
      if (
        violation.code === "23505" &&
        violation.constraint === "idx_messages_tool_result"
      ) {
        throw new DuplicateToolResultError();
      }
      throw error;
    }
  }

  async function runInsert(
    sessionId: string,
    timestamp: string,
    columns: ReturnType<typeof toStoredColumns>[],
  ): Promise<void> {
    await pool.query(
      `WITH allocated AS (
         INSERT INTO sessions (id, created_at, updated_at, next_message_seq)
         VALUES ($1, $2, $2, 1 + $3::bigint)
         ON CONFLICT (id) DO UPDATE
           SET updated_at = EXCLUDED.updated_at,
               next_message_seq = sessions.next_message_seq + $3::bigint
         RETURNING id, next_message_seq - $3::bigint AS first_seq
       )
       INSERT INTO messages
         (session_id, seq, role, content, created_at, tool_calls, tool_call_id, tool_name, origin)
       SELECT a.id, a.first_seq + r.ord - 1, r.role, r.content, $2,
              r.tool_calls, r.tool_call_id, r.tool_name, r.origin
       FROM allocated a,
            unnest($4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[])
              WITH ORDINALITY AS r(role, content, tool_calls, tool_call_id, tool_name, origin, ord)`,
      [
        sessionId,
        timestamp,
        columns.length,
        columns.map((column) => column.role),
        columns.map((column) => column.content),
        columns.map((column) => column.toolCalls),
        columns.map((column) => column.toolCallId),
        columns.map((column) => column.toolName),
        columns.map((column) => column.origin),
      ],
    );
  }

  return {
    async ensureSession(sessionId) {
      await ensureSessionRow(sessionId);
    },

    async appendMessage(sessionId, role, content) {
      await insertMessages(sessionId, [{ role, content }]);
    },

    async appendMessages(sessionId, messages) {
      await insertMessages(sessionId, messages);
    },

    async loadModelContext(sessionId) {
      assertSessionId(sessionId);
      // One statement on purpose: two reads can interleave with a compaction
      // commit and pair a new cursor with an old summary (losing turns) or the
      // reverse (duplicating them).
      const { rows } = await pool.query<QueryRow>(
        `SELECT s.summary AS summary,
                s.summary_through_seq AS summary_through_seq,
                m.seq AS seq,
                m.role AS role,
                m.content AS content,
                m.tool_calls AS tool_calls,
                m.tool_call_id AS tool_call_id,
                m.tool_name AS tool_name
         FROM sessions s
         LEFT JOIN LATERAL (
           SELECT seq, role, content, tool_calls, tool_call_id, tool_name
           FROM messages
           WHERE session_id = s.id
             AND seq > s.summary_through_seq
             AND role IN ('user', 'assistant', 'tool')
           ORDER BY seq DESC
           LIMIT $2
         ) m ON true
         WHERE s.id = $1
         ORDER BY m.seq ASC`,
        [sessionId, CONTEXT_ROW_LIMIT + 1],
      );
      if (rows.length === 0) {
        return { summary: null, summaryThroughSeq: 0, rows: [] };
      }

      const messageRows = rows
        .filter((row) => row.seq !== null && row.seq !== undefined)
        .map((row) =>
          toModelContextRow({
            seq: row.seq ?? null,
            role: row.role ?? null,
            content: row.content ?? null,
            tool_calls: row.tool_calls,
            tool_call_id: row.tool_call_id,
            tool_name: row.tool_name,
          }),
        );
      // The subquery returns the newest rows; if the safety bound cut the
      // history, keep the newest limit and drop a partial leading turn.
      const bounded =
        messageRows.length > CONTEXT_ROW_LIMIT
          ? dropPartialLeadingTurn(
              messageRows.slice(messageRows.length - CONTEXT_ROW_LIMIT),
            )
          : messageRows;

      return {
        summary: rows[0]?.summary ?? null,
        summaryThroughSeq: numberValue(rows[0]?.summary_through_seq),
        rows: bounded,
      };
    },

    async loadCompactionContext(sessionId) {
      assertSessionId(sessionId);
      // One statement, like the request path: the summary, cursor and rows
      // must come from the same moment. Oldest rows first, one extra to
      // detect a backlog.
      const { rows } = await pool.query<QueryRow>(
        `SELECT s.summary AS summary,
                s.summary_through_seq AS summary_through_seq,
                m.seq AS seq,
                m.role AS role,
                m.content AS content,
                m.tool_calls AS tool_calls,
                m.tool_call_id AS tool_call_id,
                m.tool_name AS tool_name
         FROM sessions s
         LEFT JOIN LATERAL (
           SELECT seq, role, content, tool_calls, tool_call_id, tool_name
           FROM messages
           WHERE session_id = s.id
             AND seq > s.summary_through_seq
             AND role IN ('user', 'assistant', 'tool')
           ORDER BY seq ASC
           LIMIT $2
         ) m ON true
         WHERE s.id = $1
         ORDER BY m.seq ASC`,
        [sessionId, CONTEXT_ROW_LIMIT + 1],
      );
      if (rows.length === 0) {
        return {
          summary: null,
          summaryThroughSeq: 0,
          rows: [],
          truncated: false,
        };
      }

      const messages = rows
        .filter((row) => row.seq !== null && row.seq !== undefined)
        .map((row) =>
          toModelContextRow({
            seq: row.seq ?? null,
            role: row.role ?? null,
            content: row.content ?? null,
            tool_calls: row.tool_calls,
            tool_call_id: row.tool_call_id,
            tool_name: row.tool_name,
          }),
        );
      const truncated = messages.length > CONTEXT_ROW_LIMIT;

      return {
        summary: rows[0]?.summary ?? null,
        summaryThroughSeq: numberValue(rows[0]?.summary_through_seq),
        rows: truncated ? messages.slice(0, CONTEXT_ROW_LIMIT) : messages,
        truncated,
      };
    },

    async saveSummary(sessionId, input) {
      assertSessionId(sessionId);
      // Compare-and-swap on the cursor. updated_at is intentionally untouched:
      // the dashboard reads it as conversation activity.
      const result = await pool.query(
        `UPDATE sessions
         SET summary = $1, summary_through_seq = $2
         WHERE id = $3 AND summary_through_seq = $4 AND $2 > $4`,
        [input.summary, input.throughSeq, sessionId, input.expectedThroughSeq],
      );
      return result.rowCount === 1;
    },

    async dashboardOverview(range) {
      const since = rangeStart(range);
      const [totalResult, activeResult, messagesResult, conversations] = await Promise.all([
        pool.query<QueryRow>("SELECT COUNT(*) AS count FROM sessions"),
        since
          ? pool.query<QueryRow>("SELECT COUNT(*) AS count FROM sessions WHERE updated_at >= $1", [since])
          : pool.query<QueryRow>("SELECT COUNT(*) AS count FROM sessions"),
        since
          ? pool.query<QueryRow>(
              `SELECT COUNT(*) AS count FROM messages WHERE ${countedMessageSql()} AND created_at >= $1`,
              [since],
            )
          : pool.query<QueryRow>(
              `SELECT COUNT(*) AS count FROM messages WHERE ${countedMessageSql()}`,
            ),
        loadSummaries(since),
      ]);
      return {
        totalConversations: numberValue(totalResult.rows[0]?.count),
        activeConversations: numberValue(activeResult.rows[0]?.count),
        messagesInRange: numberValue(messagesResult.rows[0]?.count),
        conversations,
      } satisfies DashboardOverview;
    },

    async loadConversation(sessionId) {
      assertSessionId(sessionId);
      const [sessionResult, messagesResult] = await Promise.all([
        pool.query<QueryRow>("SELECT created_at, updated_at FROM sessions WHERE id = $1", [sessionId]),
        pool.query<QueryRow>(
          "SELECT seq, role, content, created_at, tool_calls, tool_name, origin FROM messages WHERE session_id = $1 ORDER BY seq ASC",
          [sessionId],
        ),
      ]);
      const session = sessionResult.rows[0];
      if (!session || messagesResult.rows.length === 0) return null;
      return {
        sessionId,
        createdAt: session.created_at!,
        updatedAt: session.updated_at!,
        messages: messagesResult.rows.map((row) =>
          toStoredConversationMessage({
            seq: numberValue(row.seq),
            role: row.role!,
            content: row.content!,
            created_at: row.created_at!,
            tool_calls: row.tool_calls,
            tool_name: row.tool_name,
            origin: row.origin,
          }),
        ),
      } satisfies StoredConversation;
    },

    async appendToolCall(sessionId, name, inputJson, resultJson) {
      assertSessionId(sessionId);
      const timestamp = now().toISOString();
      await pool.query(
        `WITH allocated AS (
           INSERT INTO sessions (id, created_at, updated_at, next_tool_call_seq)
           VALUES ($1, $2, $2, 2)
           ON CONFLICT (id) DO UPDATE
             SET updated_at = EXCLUDED.updated_at,
                 next_tool_call_seq = sessions.next_tool_call_seq + 1
           RETURNING id, next_tool_call_seq - 1 AS seq
         )
         INSERT INTO tool_calls (session_id, seq, name, input_json, result_json, created_at)
         SELECT id, seq, $3, $4, $5, $6 FROM allocated`,
        [sessionId, timestamp, name, inputJson, resultJson, timestamp],
      );
    },

    async recordUsage(sessionId, clientKey, usage) {
      await pool.query(
        `INSERT INTO usage (session_id, client_key, input_tokens, output_tokens, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [sessionId, clientKey, usage.inputTokens, usage.outputTokens, now().toISOString()],
      );
    },

    async usageTokensSince(clientKey, sinceIso) {
      const result = clientKey
        ? await pool.query<QueryRow>(
            "SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM usage WHERE created_at >= $1 AND client_key = $2",
            [sinceIso, clientKey],
          )
        : await pool.query<QueryRow>(
            "SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM usage WHERE created_at >= $1",
            [sinceIso],
          );
      return numberValue(result.rows[0]?.tokens);
    },

    async close() {
      await pool.end();
    },
  };
}
