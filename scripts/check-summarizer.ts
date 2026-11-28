import { readFileSync } from "node:fs";
import { complete } from "../packages/agent/src/complete.js";
import {
  contextConfig,
  validateContextConfig,
} from "../packages/config/src/context.js";
import { modelConfig } from "../packages/config/src/model.js";
import {
  createSummarizer,
  isAcceptableSummary,
  normalizeSummaryText,
  SUMMARY_HEADINGS,
} from "../apps/api/src/services/summarizer.js";
import type { Turn } from "../apps/api/src/context/turns.js";

// A synthetic conversation only: this check must not read or print the
// private knowledge base.
const TURNS: Turn[] = [
  {
    startSeq: 1,
    endSeq: 2,
    tokens: 0,
    rows: [
      {
        seq: 1,
        role: "user",
        content:
          "I lead backend hiring at a payments company. What has Matheus built that is relevant to us?",
      },
      {
        seq: 2,
        role: "assistant",
        content:
          "The portfolio is an AI-powered chat over a knowledge base, backed by an Express/SSE API, Postgres on Neon and a static client on Cloudflare Pages.",
      },
    ],
  },
  {
    startSeq: 3,
    endSeq: 4,
    tokens: 0,
    rows: [
      {
        seq: 3,
        role: "user",
        content: "Does he have experience with streaming and provider adapters?",
      },
      {
        seq: 4,
        role: "assistant",
        content:
          "Yes. The API streams SSE tokens, normalizes provider stop reasons, and uses an OpenAI-compatible adapter that can point at OpenRouter or another compatible endpoint.",
      },
    ],
  },
];

async function main(): Promise<void> {
  if (!modelConfig.apiKey.trim()) {
    console.error(
      "No model API key configured. Set MODEL_API_KEY or OPENROUTER_API_KEY in .env.",
    );
    process.exitCode = 1;
    return;
  }

  validateContextConfig(contextConfig);

  const systemPrompt = readFileSync(
    new URL("../apps/api/prompts/summarizer.md", import.meta.url),
    "utf8",
  );
  const summarizer = createSummarizer({
    systemPrompt,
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

  console.log("Summarizer configuration:");
  console.log(`  model          ${contextConfig.summarizerModelId}`);
  console.log(`  max tokens     ${contextConfig.summaryMaxOutputTokens}`);
  console.log(`  max chars      ${contextConfig.summaryMaxChars}`);

  const startedAt = Date.now();
  const result = await summarizer.summarize({
    previousSummary: null,
    turns: TURNS,
  });
  const text = normalizeSummaryText(result.text);
  const headings = SUMMARY_HEADINGS.filter((heading) => text.includes(heading));

  console.log("\nResult:");
  console.log(`  finish reason  ${result.finishReason ?? "(none)"}`);
  console.log(
    `  usage          ${result.usage?.inputTokens ?? 0} in / ${result.usage?.outputTokens ?? 0} out`,
  );
  console.log(`  characters     ${text.length}`);
  console.log(`  headings       ${headings.length}/${SUMMARY_HEADINGS.length}`);
  console.log(`  duration       ${Date.now() - startedAt}ms`);
  console.log(
    `  accepted       ${isAcceptableSummary(result, contextConfig) ? "yes" : "no"}`,
  );

  console.log("\nSynthetic summary (safe to print: no knowledge-base content):");
  console.log(text);

  if (!isAcceptableSummary(result, contextConfig)) {
    console.error(
      "\nSummarizer check failed: the output was empty, cut off, refused, missing a heading, or too long.",
    );
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  console.error("\nSummarizer check failed:", error);
  process.exitCode = 1;
});
