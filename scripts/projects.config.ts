// The allow list for `pnpm sync:github`. Only repos listed here can ever reach
// the assistant's content corpus — GitHub is never enumerated wholesale, so
// forks, coursework and abandoned experiments stay out of its answers.
//
// Public entries take their repo link from GitHub, and their summary, stack,
// language, topics, homepage and last-push date when not overridden here.
// Private entries are config-only: visitors would hit a 404 on the repo link,
// so no link is emitted and the script makes no request for them.
export type ProjectConfig = {
  repo: string;
  // Display name shown to visitors; defaults to the repo name.
  name?: string;
  visibility: "public" | "private";
  featured: boolean;
  summary?: string;
  role?: string;
  stack?: string[];
  // Transferable capabilities, not technologies. These let a question about a
  // tool Matheus has not used ("Kafka") find the closest analogue (durable
  // message handling) instead of returning nothing.
  concepts?: string[];
  highlights: string[];
  demoUrl?: string;
};

// Order matters: featured projects first, then the order below.
export const projects: ProjectConfig[] = [
  {
    repo: "matheusgalvao1/sticker-agent",
    name: "Sticker Agent",
    visibility: "private",
    featured: true,
    summary:
      "A WhatsApp assistant that turns text, photos, stickers, GIFs and videos into " +
      "new or remixed stickers, with a credit balance per phone number.",
    stack: [
      "TypeScript",
      "Fastify",
      "OpenAI Agents SDK",
      "OpenRouter",
      "Postgres",
      "Fly.io",
    ],
    concepts: [
      "webhook ingestion",
      "durable message handling",
      "idempotency",
      "message ordering",
      "credit ledger",
      "media processing",
    ],
    highlights: [
      "The agent decides whether to generate, edit or animate, and asks one question instead of guessing when a request is unclear",
      "Messages are saved before Meta's webhook is acknowledged, and messages sent seconds apart are handled as one request",
      "Credit balances with Pix purchases through Mercado Pago",
    ],
  },
  {
    repo: "matheusgalvao1/anotAI",
    visibility: "public",
    featured: true,
    summary:
      "A local-first notes app for iOS and Android where an AI instruction surface " +
      "edits the open note in place.",
    stack: ["Dart", "Flutter", "OpenAI", "Anthropic", "Google", "OpenRouter"],
    concepts: [
      "tool calling",
      "local-first storage",
      "provider abstraction",
      "markdown persistence",
      "keychain security",
    ],
    highlights: [
      "AI editing runs real tool-calling turns that read, rewrite and patch the open note",
      "Provider API keys are kept in the OS keychain, never in app storage",
      "Notes persist as atomic, portable markdown files with import and export",
    ],
  },
  {
    repo: "matheusgalvao1/ai-powered-portfolio",
    name: "AI-Powered Portfolio",
    visibility: "public",
    featured: false,
    summary:
      "This site: a portfolio with an embedded AI agent that answers questions about " +
      "my background from a private content repository.",
    stack: ["TypeScript", "Node.js", "Express", "React", "Vite", "Neon Postgres"],
    concepts: [
      "tool-calling loop",
      "SSE streaming",
      "content retrieval",
      "rate limiting",
      "Postgres session store",
    ],
    highlights: [
      "Hand-rolled tool-calling agent loop with responses streamed over SSE",
      "Answers are grounded in a private content repository synced at release time, not the model's memory",
      "Per-IP rate limits, a daily token budget and a Postgres session store",
    ],
    demoUrl: "https://matheusgalvao.com",
  },
];
