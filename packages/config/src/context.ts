import { modelConfig } from "./model.js";

// Conversation-memory budgets. These bound cost, not the model window: every
// agent step re-bills the whole prompt against the daily token budgets.
// Compaction folds older turns into a summary once the model-facing history
// reaches the trigger, and keeps the newest turns word for word. The history
// includes tool calls and their results, which is why these are larger than a
// text-only transcript would need.
function numberFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  return raw === undefined || raw === "" ? fallback : Number(raw);
}

export const contextConfig = {
  // Start compacting when summary + verbatim history reaches this.
  historyTriggerTokens: numberFromEnv("HISTORY_TRIGGER_TOKENS", 16_000),
  // Fold until summary + verbatim history is at or below this.
  historyTargetTokens: numberFromEnv("HISTORY_TARGET_TOKENS", 8_000),
  // Newest turns that are never folded.
  historyMinVerbatimTurns: numberFromEnv("HISTORY_MIN_VERBATIM_TURNS", 2),
  // Most history ever sent in one request.
  historyHardCapTokens: numberFromEnv("HISTORY_HARD_CAP_TOKENS", 32_000),
  // Most history folded in one summarizer call.
  compactionMaxFoldTokens: numberFromEnv("COMPACTION_MAX_FOLD_TOKENS", 12_000),
  // Kill switch for writing new summaries; the loader still honours one.
  compactionEnabled: process.env.COMPACTION_ENABLED?.toLowerCase() !== "false",
  summarizerModelId:
    process.env.SUMMARIZER_MODEL_ID?.trim() || modelConfig.modelId,
  // Larger than the summary we ask for because reasoning tokens count
  // against max_tokens on the configured models.
  summaryMaxOutputTokens: numberFromEnv("SUMMARY_MAX_OUTPUT_TOKENS", 2_000),
  summaryMaxChars: numberFromEnv("SUMMARY_MAX_CHARS", 6_000),
} as const;

export function validateContextConfig(config: typeof contextConfig): void {
  const {
    historyTriggerTokens,
    historyTargetTokens,
    historyMinVerbatimTurns,
    historyHardCapTokens,
    compactionMaxFoldTokens,
    summaryMaxOutputTokens,
    summaryMaxChars,
  } = config;

  if (
    !(
      historyTargetTokens > 0 &&
      historyTargetTokens < historyTriggerTokens &&
      historyTriggerTokens < historyHardCapTokens
    )
  ) {
    throw new Error(
      "Invalid context configuration: HISTORY_TARGET_TOKENS must be > 0 and " +
        "less than HISTORY_TRIGGER_TOKENS, which must be less than " +
        "HISTORY_HARD_CAP_TOKENS.",
    );
  }
  if (!Number.isInteger(historyMinVerbatimTurns) || historyMinVerbatimTurns < 1) {
    throw new Error(
      "Invalid context configuration: HISTORY_MIN_VERBATIM_TURNS must be an integer >= 1.",
    );
  }
  if (!(compactionMaxFoldTokens > 0)) {
    throw new Error(
      "Invalid context configuration: COMPACTION_MAX_FOLD_TOKENS must be > 0.",
    );
  }
  if (!(summaryMaxOutputTokens > 0) || !(summaryMaxChars > 0)) {
    throw new Error(
      "Invalid context configuration: SUMMARY_MAX_OUTPUT_TOKENS and " +
        "SUMMARY_MAX_CHARS must be > 0.",
    );
  }
}
