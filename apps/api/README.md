# @portfolio/api

REST API for the portfolio chatbot. TypeScript, Express, no framework beyond that. Request/stream types come from `@portfolio/shared`; model/server/CORS/agent-limit config comes from `@portfolio/config`; the agent loop and tools come from `@portfolio/agent` and `@portfolio/tools`.

## Running

From the repo root:

```bash
pnpm --filter @portfolio/api dev
```

or just `pnpm start:api` / `pnpm dev` (both apps) from the root. Listens on `http://localhost:3001` by default. Development runs via `tsx watch`; production runs from the root Dockerfile on Fly.io. `pnpm --filter @portfolio/api typecheck` runs `tsc --noEmit`.

## The agent

Each `/chat` request runs a hand-rolled agent loop (`@portfolio/agent`, 12-factor pattern — no agent framework):

- **Unified reducer state**: one object carries `steps`, `status`, the native message array, and the final answer — the loop is state-in/state-out, unit-tested without mocking HTTP (`packages/agent/src/loop.test.ts`).
- **Native messages, no serialization**: the loop sends a real multi-turn message array (server-loaded session history, this turn's request with any attachment content parts) and appends the assistant's tool-call messages and tool results as it runs. Every step sees the real conversation shape.
- **Plain-text termination**: the model answers by writing text with no tool calls — that response is the final answer, already streamed to the user. Tool calls mean "keep going"; a tool-free response means "done".
- **Bounded emptiness**: an empty tool-free response gets one retry with a system nudge; a second one fails the turn through the `max_steps` path.
- **Truncation detection**: `stopReason` is captured per step. A `max_tokens` truncation completes with the partial text and logs a loud server-side warning; truncation isn't surfaced to the client yet by design.

Tools (`@portfolio/tools`): `search_content` and `read_content` over the generated `knowledge/content.json` corpus, `ask_user` for a clarifying question that ends the turn, and `notify_owner` for a confirmed note to the owner. `apps/api/src/tools.ts` is the single roster: the callable registry and the prompt sections are both built from it, and each tool carries its own guidance, prompt order, and activity label. Per-tool dependencies, limits and degradation rules are documented in [`../../packages/tools/README.md`](../../packages/tools/README.md); inputs are Zod-validated, unknown tools are rejected, execution errors become safe tool results (no stack traces), and `MAX_TOOL_CALLS` caps each request.

`ask_user` ends the turn: the client renders its options as buttons plus an Other row that focuses the composer. The call is stored without a result, and the visitor's reply to the next request closes it. `POST /chat` still takes only `{ message }`; the server reads that message against the open question. A reply that is an option's text or its letter (`B`, `b.`) becomes the result of the call and no user message is stored. Any other reply, and any reply with attachments, closes the call with a fixed note and is stored as an ordinary user message. The rules live in `resolveQuestionReply` (`@portfolio/shared`) and the web client applies the same ones, so a picked option shows on the card and has no chat bubble. If two requests answer the same question, the first one wins and the second is stored as a plain message.

A new conversation starts with the greeting and starter options the client shows without a model call. The first request writes that opening into the history (a "Hi" from the visitor, then the greeting with the starter question as an `ask_user` call), so the first reply is read as the answer to it. Those two rows carry `origin = 'welcome'`: the model reads them, while titles and message counts in the admin dashboard leave them out. The text lives in `@portfolio/shared` and is used by both sides.

## Endpoints

### `GET /health`

Returns `{ "status": "ok" }`, plus `contentSha` when the image was built with a synced content snapshot. Does not call the model.

### `POST /chat`

Body:

```ts
{
  message: string;          // hard-capped at MAX_MESSAGE_CHARS (8,000)
  sessionId: string;        // client-generated UUID; the server keeps the
                            // transcript and the model's context under it
  attachments?: Array<{ id, name, mimeType, data }>;  // base64; images, text, and bounded PDFs
}
```

Responds as `text/event-stream` (SSE), one JSON object per `data:` frame:

```ts
{ type: "start"; requestId: string; sessionId: string }
{ type: "token"; value: string; messageId?: string }
{ type: "message_end"; messageId: string; final: boolean; truncated?: boolean }
{ type: "tool"; name: string; status: "started" | "completed"; label?: string; toolCallId?: string } // name and display label only — never arguments or results
{ type: "question"; questionId: string; question: string; options: string[] } // the turn ends; the client offers the options as buttons, and the next message answers it
{ type: "thinking"; status: "started" | "stopped" }               // only on models that emit reasoning deltas
{ type: "complete" }
{ type: "error"; code: string; message: string }
```

Each model call that produces text gets its own `messageId`; `message_end` closes it and says whether it was the final answer. The API persists each model response as its own row, with the tool calls it made, and each tool result as a row after it, so the live UI, admin transcript, and next-turn model history agree.

The conversation lives **server-side** in the configured session store: the client only sends its session id, and the server loads the model-facing history (most recent entries, clamped) and appends each turn — including markers when a turn is stopped or fails. Development uses SQLite; production uses Neon Postgres. Aborted requests also abort the upstream model call.

PDF attachments are limited to 3 MiB and 10 pages each. The browser checks the page limit for user feedback; the API independently validates the PDF in a short-lived worker before storing the turn. PDFs are sent as native file parts to OpenRouter and require `MODEL_SUPPORTS_PDF=true` (the default only allows the configured GPT Luna slug); other models receive a clear attachment error. Raw PDF data is not stored in the transcript.

Non-streaming error responses (400 validation, 429 rate limit/concurrency) use the PRD 15.2 envelope: `{ error: { code, message, requestId } }`.

### `GET /admin/overview` and `GET /admin/conversations/:sessionId`

These read-only routes back the dashboard at `/admin`. Local development is bound to loopback. In production, every request must include a valid Cloudflare Access JWT for the configured issuer and audience and match `ADMIN_ACCESS_EMAIL`; missing configuration fails closed with 404. Configure an Access application for the API admin path and an allow policy for your email before enabling the dashboard in Pages.

## Structure

```text
src/
  server.ts            Wiring only: builds dependencies, mounts middleware/handlers
  middleware/cors.ts       CORS headers, reads @portfolio/config's corsConfig
  middleware/apiKey.ts     Checks X-Api-Key against API_KEY if set (no-op if unset)
  middleware/rateLimit.ts  Per-IP fixed-window limiter on POST /chat
  handlers/            Thin HTTP layer: Zod-validate the request, translate
                        service events to SSE via @portfolio/shared's formatSseEvent
    admin.ts              Read-only conversation monitoring endpoints
  middleware/cloudflareAccess.ts  Verifies Cloudflare Access JWTs for admin reads
  services/chatService.ts   Session/request ids, running the agent, recording the
                             turn, complete/error events — knows nothing about HTTP
  services/compaction.ts    Folds older turns into the rolling summary after a response
  services/summarizer.ts    Formats turns for the summarizer and checks its output
  context/             Pure logic for what the model reads: turn grouping, the
                        token window, fold planning, the history repair, reading
                        a reply against an open question, and the opening of a
                        new conversation
  agent.ts             Composition root for the loop: OpenRouter step + loop deps
  tools.ts             The tool roster: which tools this deployment exposes, and
                       the prompt sections built from the same list
  content.ts           Loads and validates the generated content corpus
  sources.ts           Derives citable sources from the knowledge base's ## headings
  prompt.ts            Builds the system prompt from prompts/system.md, the
                       knowledge base, and each registered tool's own guidance
  sessionStore.ts      SQLite (node:sqlite) adapter for sessions, messages
                       (text, tool calls and tool results), and usage
  postgresStore.ts     Standard PostgreSQL adapter used by production
  migrations/          Versioned PostgreSQL schema migrations
  budget.ts            Daily token budget ledger (SQL-backed; memory variant for tests)
```

## Session storage

Local development defaults to SQLite at `SESSION_DB_PATH` (`./data/sessions.db`, gitignored). Production selects Postgres with `SESSION_STORE=postgres` and the pooled Neon `DATABASE_URL` Fly secret. Message rows are append-only — the full transcript is kept for analytics; compaction only adds a rolling summary and a cursor to the session row and never rewrites history. Tool calls and their results are part of that transcript: an assistant row carries the calls it made, each result is its own `tool` row, and a model step is written atomically once its results exist, so a call is never stored without its result. Usage rows record tokens per request and back the daily budget circuit breaker, so budgets survive restarts.

## Privacy

What this deployment stores: chat transcripts keyed by a random, client-generated session UUID (the public chat has no account identity), the tool calls made in them and their results (which can include knowledge-base excerpts), and per-request token-usage rows that include the client IP (used only for abuse budgets). The private admin dashboard uses Cloudflare Access authentication; its cookies are not stored by this app. There is no automated retention yet — transcripts are kept until the operator deletes them, and the chat composer shows a one-line notice telling users that conversations are stored server-side. Keep that notice and this section in sync if storage changes.

## Deployment

The `Dockerfile` at the repo root builds a single portable container (Fly.io today, AWS-mappable later — see `fly.toml` for the current manifest). The full production runbook, including Cloudflare Pages, DNS, environment, and data requirements, is in [`../../docs/deployment.md`](../../docs/deployment.md).

## Environment variables

See the root `.env.example`. `OPENROUTER_API_KEY` (or `MODEL_API_KEY`) is required. `OPENROUTER_MODEL_ID` defaults to `deepseek/deepseek-v4-flash-0731`; set `MODEL_PROVIDER=openai-compatible` plus `MODEL_BASE_URL` to use another OpenAI-compatible endpoint. `OPENROUTER_SITE_URL` and `OPENROUTER_SITE_NAME` are optional attribution headers. `MODEL_SUPPORTS_PDF` declares native PDF input. `ALLOWED_ORIGINS` is a comma-separated exact-origin allowlist for browser CORS. `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are optional private settings for `notify_owner`; with either unset the tool is not registered. `ADMIN_ACCESS_TEAM_DOMAIN`, the API Access application's `ADMIN_ACCESS_AUD`, and `ADMIN_ACCESS_EMAIL` are required to expose production admin data. `PORT`, `SESSION_STORE` (defaults to `sqlite`), `SESSION_DB_PATH` (SQLite only), `DATABASE_URL` (required in Postgres mode), `MAX_AGENT_ITERATIONS` (default 20), `MAX_TOOL_CALLS` (default 60), `MAX_OUTPUT_TOKENS` (default 4096), the `HISTORY_*`, `COMPACTION_*` and `SUMMARY_*` budgets (see `.env.example`), rate/concurrency/budget limits, and `API_KEY` have working defaults (or are disabled) if unset.

`API_KEY`, if set, requires every `POST /chat` request to send a matching `X-Api-Key` header — this is **not** user authentication (recruiters never sign in), just a deterrent against direct abuse of the endpoint beyond CORS. It's not a real secret once it ships in the web client's built bundle.

Conversation history is token-budgeted rather than row-capped: the model receives a rolling summary of older turns plus the newest turns word for word, including the tool calls it made in them and their results. Every window is checked before it is sent, and a call or result that does not pair up is left out (`[chat] context_repaired` in the logs), so one bad row cannot break a conversation. The history window is capped at `HISTORY_HARD_CAP_TOKENS` per request, and turns are never split. Compaction runs after the response has been streamed and closes the connection, so it never delays the visitor; a failed summary changes nothing and is retried on a later turn, and a summary that only exceeds the character limit (`SUMMARY_MAX_CHARS`, 6000 by default) is retried once with a tighter word budget. The summarizer uses the chat model unless `SUMMARIZER_MODEL_ID` is set; after three consecutive failures a session stops retrying until the process restarts, and the hard cap keeps requests bounded meanwhile. Run `pnpm check:summarizer` to exercise the summarizer against the configured model with a synthetic conversation.

The API supports two `SessionStore` adapters: local SQLite (`SESSION_STORE=sqlite`, the default) and standard PostgreSQL (`SESSION_STORE=postgres`, `DATABASE_URL`). Do not put the production Neon URL in the local `.env`; production receives the pooled runtime URL as a Fly secret. Production releases apply schema migrations using the direct, non-pooled GitHub secret `NEON_MIGRATION_DATABASE_URL`. The one-time SQLite importer requires `SQLITE_DB_PATH`, `DATABASE_URL`, and the explicit confirmation `ALLOW_DATABASE_IMPORT=YES`; it refuses to import into non-empty application tables.
