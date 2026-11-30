import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { complete } from "@portfolio/agent";
import { createPortfolioAgent } from "./agent.js";
import { buildSystemPrompt } from "./prompt.js";
import { createPortfolioToolset } from "./tools.js";
import { createUrgentContactNotifier } from "./notifier.js";
import { loadPortfolioProjects } from "./portfolio.js";
import { loadLearningPaths } from "./learningPaths.js";
import { createSessionStore } from "./sessionStore.js";
import { createPostgresSessionStore } from "./postgresStore.js";
import { createSqlBudgetLedger } from "./budget.js";
import { createChatService } from "./services/chatService.js";
import { createCompactionService } from "./services/compaction.js";
import { createSummarizer } from "./services/summarizer.js";
import { healthHandler } from "./handlers/health.js";
import { createChatHandler } from "./handlers/chat.js";
import { createContactHandler } from "./handlers/contact.js";
import { createAdminRouter } from "./handlers/admin.js";
import { createCloudflareAccessMiddleware } from "./middleware/cloudflareAccess.js";
import { corsMiddleware } from "./middleware/cors.js";
import { apiKeyMiddleware } from "./middleware/apiKey.js";
import { createRateLimitMiddleware } from "./middleware/rateLimit.js";
import { createConcurrencyMiddleware } from "./middleware/concurrency.js";
import {
  agentConfig,
  budgetConfig,
  contactConfig,
  modelConfig,
  serverConfig,
  contextConfig,
  validateContextConfig,
} from "@portfolio/config";

const apiDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRootDir = join(apiDir, "../..");

const knowledgeBase = readFileSync(join(repoRootDir, "knowledge/knowledge-base.md"), "utf8");
const projects = loadPortfolioProjects(join(repoRootDir, "knowledge/portfolio.json"));
const learningPaths = loadLearningPaths(join(repoRootDir, "knowledge/learning-paths.json"));

// The roster decides both what the model can call and which tool sections the
// prompt carries, so the two can never drift.
const toolset = createPortfolioToolset({
  contact: contactConfig,
  projects,
  learningPaths,
  // Undefined when either Telegram setting is missing, which keeps the tool out
  // of the roster and out of the prompt.
  notifier: createUrgentContactNotifier(),
});

const systemPrompt = buildSystemPrompt({
  systemPromptPath: join(apiDir, "prompts/system.md"),
  knowledgeBase,
  toolSections: toolset.promptSections,
});
const summarizerPrompt = readFileSync(
  join(apiDir, "prompts/summarizer.md"),
  "utf8",
);

const agent = createPortfolioAgent({
  systemPrompt,
  provider: modelConfig.provider,
  apiKey: modelConfig.apiKey,
  baseUrl: modelConfig.baseUrl,
  modelId: modelConfig.modelId,
  supportsNativePdf: modelConfig.supportsNativePdf,
  siteUrl: modelConfig.siteUrl,
  siteName: modelConfig.siteName,
  maxOutputTokens: modelConfig.maxOutputTokens,
  temperature: modelConfig.temperature,
  maxIterations: agentConfig.maxIterations,
  maxToolCalls: agentConfig.maxToolCalls,
  toolset,
});

function createConfiguredSessionStore() {
  if (serverConfig.sessionStore === "sqlite") {
    return createSessionStore({ dbPath: serverConfig.sessionDbPath });
  }
  if (serverConfig.sessionStore === "postgres") {
    if (!serverConfig.databaseUrl) {
      throw new Error("SESSION_STORE=postgres requires DATABASE_URL");
    }
    return createPostgresSessionStore({ connectionString: serverConfig.databaseUrl });
  }
  throw new Error(`Unsupported SESSION_STORE: ${serverConfig.sessionStore}`);
}

const store = createConfiguredSessionStore();
const ledger = createSqlBudgetLedger({
  store,
  globalDailyTokens: budgetConfig.globalDailyTokens,
  perIpDailyTokens: budgetConfig.perIpDailyTokens,
});
const chatService = createChatService({ agent, store, ledger });
const summarizer = createSummarizer({
  systemPrompt: summarizerPrompt,
  maxOutputTokens: contextConfig.summaryMaxOutputTokens,
  completeFn: (input) =>
    complete({
      provider: modelConfig.provider,
      apiKey: modelConfig.apiKey,
      baseUrl: modelConfig.baseUrl,
      modelId: contextConfig.summarizerModelId,
      siteUrl: modelConfig.siteUrl,
      siteName: modelConfig.siteName,
      ...input,
    }),
});
const compaction = createCompactionService({
  store,
  summarizer,
  ledger,
  config: contextConfig,
});
const rateLimitMiddleware = createRateLimitMiddleware();
const concurrencyMiddleware = createConcurrencyMiddleware();

const app = express();
const isProduction = process.env.NODE_ENV === "production";
const chatBodyParser = express.json({ limit: "20mb" });
// TRUST_PROXY must be set in production (behind Cloudflare/nginx) for req.ip
// to be the real client IP — the rate limiter and budget ledger key on it.
if (serverConfig.trustProxy !== undefined) {
  app.set("trust proxy", serverConfig.trustProxy);
}
app.use(corsMiddleware);

app.get("/health", healthHandler);
app.get("/contact", createContactHandler({ contact: contactConfig }));
app.use(
  "/admin",
  createAdminRouter({
    store,
    enabled: true,
    authorize: isProduction
      ? createCloudflareAccessMiddleware(serverConfig.adminAccess)
      : undefined,
  }),
);
app.post(
  "/chat",
  apiKeyMiddleware,
  rateLimitMiddleware,
  concurrencyMiddleware,
  // Admit the request before allocating/parsing the inline base64 body.
  // Four 3 MiB files expand to roughly 16 MiB of JSON.
  chatBodyParser,
  createChatHandler({ chatService, compaction }),
);

async function startServer(): Promise<void> {
  try {
    validateContextConfig(contextConfig);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
    return;
  }

  try {
    // Fail startup rather than reporting healthy while the selected store is
    // unavailable or its Postgres migrations have not been applied.
    await store.usageTokensSince(null, new Date(0).toISOString());
    // Also touch the compaction columns: migration 003 must be applied before
    // this build serves traffic, even when no session exists yet.
    await store.loadModelContext("00000000-0000-4000-8000-000000000000");
  } catch (error) {
    console.error("Could not connect to the configured session store:", error);
    await store.close();
    process.exitCode = 1;
    return;
  }

  app.listen(serverConfig.port, isProduction ? "0.0.0.0" : "127.0.0.1", () => {
    console.log(`API listening on http://localhost:${serverConfig.port}`);
  });
}

void startServer();
