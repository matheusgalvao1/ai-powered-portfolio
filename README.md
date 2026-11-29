# AI-Powered Portfolio

A personal portfolio site with an embedded AI chatbot that answers questions about professional background, skills, projects, and experience — grounded in a knowledge base maintained in Notion, not the model's own memory.

TypeScript throughout: a streaming Express API running a hand-rolled tool-calling agent loop, a chat-first Vite + React frontend, and shared packages for the wire contract, config, agent loop, and tools.

This repo is a pnpm monorepo:

```text
apps/
  api/    REST API — chat endpoint, streaming, session logging
  web/    Vite + React chat-first frontend, deployed as a static site to Cloudflare Pages
packages/
  shared/   Wire-contract types (ChatRequest, ChatStreamEvent), Zod schemas, SSE helpers
  config/   Model/server/CORS/agent-limit configuration, read from env
  agent/    State-reducer agent loop: native multi-turn messages, plain-text
            termination, OpenRouter streaming step
  tools/    Tool registry + contact, projects, learning-path,
            clarifying-question, and urgent-contact tools
knowledge/
  knowledge-base.md        Generated locally from Notion — not committed (see below)
  notion-template.md       The expected Notion page structure for the sync — follow it
  portfolio.json           Generated from the project allow list — not committed either
  learning-paths.json      Generated from the private portfolio-content repo — never committed
scripts/
  sync-notion.ts      Pulls the knowledge base from Notion into knowledge/
                      (page structure: knowledge/notion-template.md)
  sync-github.ts      Builds knowledge/portfolio.json from the allow list in
                      projects.config.ts plus public GitHub metadata
  sync-learning-paths.ts  Copies the catalogue out of a private portfolio-content
                      checkout into knowledge/learning-paths.json
  projects.config.ts  Which repos the assistant may talk about, and the curated
                      wording (summaries, stack, highlights) for each one
```

`apps/api` and `apps/web` each have their own README with details specific to that app.

## Prerequisites

- Node.js 22.5+ (`node:sqlite` is used by the API session store)
- pnpm

## Setup

```bash
pnpm install
cp .env.example .env
```

Fill in `.env`:

| Variable | Used by | Notes |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | API | OpenRouter API key (or set `MODEL_API_KEY` for another provider) |
| `OPENROUTER_MODEL_ID` | API | Defaults to `deepseek/deepseek-v4-flash-0731` if unset |
| `OPENROUTER_SITE_URL` | API | Optional site URL used for OpenRouter attribution |
| `OPENROUTER_SITE_NAME` | API | Optional app name used for OpenRouter attribution |
| `MODEL_PROVIDER` | API | `openrouter` (default) or `openai-compatible` |
| `MODEL_BASE_URL` | API | Override the OpenAI-compatible endpoint |
| `MODEL_API_KEY` | API | Override the API key; falls back to `OPENROUTER_API_KEY` |
| `MODEL_SUPPORTS_PDF` | API | Explicit native-PDF capability; defaults to GPT Luna only |
| `NOTION_API_KEY` | Notion sync | Internal integration secret |
| `NOTION_ROOT_PAGE_ID` | Notion sync | Root page containing the knowledge base |
| `TELEGRAM_BOT_TOKEN` | API | Optional urgent-contact secret; tool disabled when unset |
| `TELEGRAM_CHAT_ID` | API | Optional urgent-contact destination; keep private |

`.env` is gitignored; both apps and scripts read it automatically, no manual `export` needed.

## Urgent-contact notifications

A visitor can ask the assistant to pass along a short note to the owner.
The tool (`request_urgent_contact`) is registered only when both
`TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set; otherwise it does not
exist as far as the model is concerned.

One-time setup:

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Send the bot `/start` from the owner's account. A bot cannot message a user
   who has never messaged it first.
3. Read the chat id from `https://api.telegram.org/bot<token>/getUpdates`
   (`message.chat.id`) and set both variables.

The model sees a generic contact tool: its name, description, and input schema
contain no channel, destination, or phone details. The token and chat id stay
in the API process, and only a success/failure result flows back into the
conversation. No phone number is stored or configured — the chat id is an
opaque identifier. Delivery failures are logged without the credential or
destination. Abuse is limited to one note per conversation plus a global
five-minute cooldown (process-local, so a restart clears it).

## Running it

```bash
pnpm dev          # API on :3001 and web client on :3000, together
pnpm start:api    # API only
pnpm start:web    # web client only
```

Open `http://localhost:3000` and chat.

## Chat presentation

The transcript renders each assistant turn as an ordered timeline by default:
narration, thinking/tool activity, and the final answer stay in sequence. For
the compact one-line status presentation, build with
`VITE_TURN_PRESENTATION=status`, or append `?presentation=status` to the page
URL locally. Both modes read the same stored transcript, so switching does not
rewrite conversations.

## Other commands

```bash
pnpm typecheck    # tsc --noEmit across every package/app
pnpm build        # builds the static web frontend for Cloudflare Pages
```

## Knowledge base

The chatbot's knowledge lives in Notion, not in this repo. `knowledge/knowledge-base.md` is generated locally:

```bash
pnpm sync:notion
```

This overwrites `knowledge/knowledge-base.md` from the Notion page referenced by `NOTION_ROOT_PAGE_ID`. The file is gitignored on purpose because it contains personal content synced from Notion. The API reads this local file at startup; it never calls Notion at request time.

Restart the API after syncing to pick up changes.
The production release workflow regenerates this file from Notion before it
deploys the API; it is never committed or uploaded as a workflow artifact.
The weekly Notion workflow redeploys only the API when the generated content
changes; frontend deployments remain tied to a GitHub Release.

## Projects

The `list_projects` tool answers only from `knowledge/portfolio.json`, which is
built from an allow list rather than by enumerating GitHub:

```bash
pnpm sync:github
```

Only repos listed in `scripts/projects.config.ts` can appear, so forks,
coursework and abandoned experiments stay out of the assistant's answers.
Public entries take their repo link, language, topics and homepage from GitHub.
Private entries are config-only and never fetched: the repo page would 404 for
visitors, so no link is emitted. The artifact is gitignored and regenerated
before every deploy; if it is missing, the API logs a warning and leaves the
tool out of the registry instead of failing to start.

## Learning paths

The CodeSignal paths Matheus designed and wrote live in a **private**
companion repository, `matheusgalvao1/portfolio-content` — 52 paths and 204
courses, each with what it teaches, what learners build, topics, tools and
per-course summaries. They are work product, so neither the content nor its
history belongs in this public repo.

Before deploying, the release workflow checks that repository out with a
read-only deploy key and regenerates the local artifact:

```bash
LEARNING_PATHS_SOURCE=../portfolio-content/learning-paths.json pnpm sync:learning-paths
```

This writes `knowledge/learning-paths.json`, which is gitignored like the
knowledge base and copied into the API image. The schema in
`packages/tools/src/learningPaths.ts` validates the export at sync time, so a
bad file fails the deploy instead of silently disabling the tools.

Two tools read the artifact:

- `list_learning_paths` filters the catalogue (free-text query, level, target
  job, tool) into a compact index.
- `get_learning_path_details` returns one path in full, including every course.

Deprecated paths stay fetchable by id but are hidden from the default list.
Update the private repository, not this one; the weekly refresh picks changes
up and redeploys the API when the digest moves.

## Production Deployment

The production topology, current Cloudflare Pages/Fly settings, DNS, secrets,
deployment commands, and local-only knowledge-file caveats are documented in
[`docs/deployment.md`](docs/deployment.md).
