import { estimateTokens, summaryTokens } from "../context/estimate.js";
import { planFold } from "../context/foldPlan.js";
import { groupTurns } from "../context/turns.js";
import type { BudgetLedger } from "../budget.js";
import type { ModelContext, SessionStore } from "../sessionStore.js";
import {
  normalizeSummaryText,
  summaryRejection,
  type Summarizer,
  type SummarizerResult,
} from "./summarizer.js";

export type CompactionConfig = {
  compactionEnabled: boolean;
  historyTriggerTokens: number;
  historyTargetTokens: number;
  historyMinVerbatimTurns: number;
  compactionMaxFoldTokens: number;
  summaryMaxChars: number;
};

export type CompactionService = {
  // Never rejects: compaction runs after the response and must not surface
  // errors to the request path.
  maybeCompact(sessionId: string, clientKey: string): Promise<void>;
};

const MAX_FAILURES = 3;
const MAX_PASSES = 3;

function estimateContext(context: ModelContext): number {
  return (
    summaryTokens(context.summary) +
    context.rows.reduce((total, row) => total + estimateTokens(row.content), 0)
  );
}

export function createCompactionService({
  store,
  summarizer,
  ledger,
  config,
  now = () => new Date(),
}: {
  store: SessionStore;
  summarizer: Summarizer;
  ledger: BudgetLedger;
  config: CompactionConfig;
  now?: () => Date;
}): CompactionService {
  // Process-local, like the rate limiter and concurrency maps: one run per
  // session, a single re-check, and consecutive failures per session.
  const running = new Set<string>();
  const pending = new Set<string>();
  const failures = new Map<string, number>();

  function recordFailure(sessionId: string): void {
    failures.set(sessionId, (failures.get(sessionId) ?? 0) + 1);
  }

  function logFailure(
    sessionId: string,
    pass: number,
    reason: string,
    detail: string,
    durationMs: number,
  ): void {
    // Metadata only: never message or summary text.
    console.warn(
      `[compaction] failed session=${sessionId} pass=${pass} ` +
        `reason=${reason} ${detail} durationMs=${durationMs}`,
    );
  }

  async function runOnce(sessionId: string, clientKey: string): Promise<void> {
    // The oldest rows, not the newest: with a backlog, the request window
    // would skip the rows the summary has to cover next.
    let context = await store.loadCompactionContext(sessionId);
    if (!context.truncated && estimateContext(context) < config.historyTriggerTokens) {
      return;
    }

    for (let pass = 0; pass < MAX_PASSES; pass += 1) {
      const before = estimateContext(context);
      if (
        pass > 0 &&
        !context.truncated &&
        before <= config.historyTargetTokens
      ) {
        return;
      }

      const turns = groupTurns(context.rows);
      const plan = planFold(turns, summaryTokens(context.summary), {
        // A backlog must make progress: fold as much as the batch limit
        // allows instead of stopping at the usual target.
        targetTokens: context.truncated ? 0 : config.historyTargetTokens,
        minVerbatimTurns: config.historyMinVerbatimTurns,
        maxFoldTokens: config.compactionMaxFoldTokens,
      });
      if (!plan) {
        console.log(
          `[compaction] not_foldable session=${sessionId} pass=${pass + 1} ` +
            `tokens=${before}`,
        );
        return;
      }

      if (!(await ledger.hasHeadroom(clientKey))) {
        return;
      }

      const startedAt = now().getTime();
      let result: SummarizerResult;
      try {
        result = await summarizer.summarize({
          previousSummary: context.summary,
          turns: plan.fold,
        });
        // Billed whether or not the summary is accepted.
        if (result.usage) {
          await ledger.record(clientKey, sessionId, result.usage);
        }

        // A summary that only failed the length limit is retried once with a
        // tighter word budget; the same input otherwise.
        if (summaryRejection(result, config) === "length") {
          result = await summarizer.summarize(
            { previousSummary: context.summary, turns: plan.fold },
            { retryLength: true },
          );
          if (result.usage) {
            await ledger.record(clientKey, sessionId, result.usage);
          }
        }
      } catch (error) {
        recordFailure(sessionId);
        logFailure(
          sessionId,
          pass + 1,
          "error",
          `error=${error instanceof Error ? error.name : "unknown"}`,
          now().getTime() - startedAt,
        );
        return;
      }

      const rejection = summaryRejection(result, config);
      if (rejection !== null) {
        recordFailure(sessionId);
        logFailure(
          sessionId,
          pass + 1,
          "rejected",
          `rule=${rejection} finish=${result.finishReason ?? "none"}`,
          now().getTime() - startedAt,
        );
        return;
      }

      const saved = await store.saveSummary(sessionId, {
        summary: normalizeSummaryText(result.text),
        throughSeq: plan.throughSeq,
        expectedThroughSeq: context.summaryThroughSeq,
      });
      if (!saved) {
        console.log(
          `[compaction] conflict session=${sessionId} pass=${pass + 1} ` +
            `expectedThroughSeq=${context.summaryThroughSeq}`,
        );
        return;
      }

      failures.delete(sessionId);
      context = await store.loadCompactionContext(sessionId);
      console.log(
        `[compaction] completed session=${sessionId} pass=${pass + 1} ` +
          `turnsFolded=${plan.fold.length} before=${before} ` +
          `after=${estimateContext(context)} ` +
          `durationMs=${now().getTime() - startedAt}`,
      );
    }
  }

  async function maybeCompact(
    sessionId: string,
    clientKey: string,
  ): Promise<void> {
    if (!config.compactionEnabled) {
      return;
    }
    if ((failures.get(sessionId) ?? 0) >= MAX_FAILURES) {
      return;
    }
    if (running.has(sessionId)) {
      // One re-check after the active run; a success resets the budget.
      pending.add(sessionId);
      return;
    }

    running.add(sessionId);
    try {
      await runOnce(sessionId, clientKey);
    } catch (error) {
      recordFailure(sessionId);
      logFailure(
        sessionId,
        0,
        "error",
        `error=${error instanceof Error ? error.name : "unknown"}`,
        0,
      );
    } finally {
      running.delete(sessionId);
      if (pending.delete(sessionId)) {
        void maybeCompact(sessionId, clientKey);
      }
    }
  }

  return { maybeCompact };
}
