import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionStore } from "../sessionStore.js";
import type { BudgetLedger } from "../budget.js";
import type { SessionStore } from "../sessionStore.js";
import {
  createCompactionService,
  type CompactionConfig,
} from "./compaction.js";
import type { Summarizer } from "./summarizer.js";

const SESSION_ID = "7c9e6679-742f-40de-944b-e07fc1f90ae7";
const VALID = "## What was discussed\nThe user asked about the API.";
const CONTENT = "x".repeat(100); // 33 estimated tokens per row

const CONFIG: CompactionConfig = {
  compactionEnabled: true,
  historyTriggerTokens: 100,
  historyTargetTokens: 40,
  historyMinVerbatimTurns: 1,
  compactionMaxFoldTokens: 1_000,
  summaryMaxChars: 4_000,
};

afterEach(() => {
  vi.restoreAllMocks();
});

function makeLedger(headroom = true) {
  return {
    hasHeadroom: vi.fn(async () => headroom),
    record: vi.fn(async () => undefined),
    remainingGlobalTokens: vi.fn(async () => 1_000_000),
  } satisfies BudgetLedger;
}

function makeSummarizer(
  result: { text: string; finishReason: string | null; usage?: { inputTokens: number; outputTokens: number } } = {
    text: VALID,
    finishReason: "stop",
    usage: { inputTokens: 50, outputTokens: 20 },
  },
): Summarizer & { summarize: ReturnType<typeof vi.fn> } {
  return {
    summarize: vi.fn(async () => result),
  } as unknown as Summarizer & { summarize: ReturnType<typeof vi.fn> };
}

async function seedTurns(
  store: SessionStore,
  turns: number,
  content = CONTENT,
): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await store.appendMessage(SESSION_ID, "user", content);
    await store.appendMessage(SESSION_ID, "assistant", content);
  }
}

function makeService({
  store,
  summarizer,
  ledger,
  config = CONFIG,
}: {
  store: SessionStore;
  summarizer: Summarizer;
  ledger: BudgetLedger;
  config?: CompactionConfig;
}) {
  return createCompactionService({ store, summarizer, ledger, config });
}

describe("createCompactionService", () => {
  it("does nothing below the trigger", async () => {
    const store = createSessionStore({ dbPath: ":memory:" });
    const summarizer = makeSummarizer();
    await seedTurns(store, 1);
    const service = makeService({ store, summarizer, ledger: makeLedger() });

    await service.maybeCompact(SESSION_ID, "1.1.1.1");

    expect(summarizer.summarize).not.toHaveBeenCalled();
  });

  it("folds the oldest turns, saves the cursor and reloads", async () => {
    const store = createSessionStore({ dbPath: ":memory:" });
    const summarizer = makeSummarizer();
    const ledger = makeLedger();
    await seedTurns(store, 2);
    const service = makeService({ store, summarizer, ledger });

    await service.maybeCompact(SESSION_ID, "1.1.1.1");

    expect(summarizer.summarize).toHaveBeenCalledTimes(1);
    const context = await store.loadModelContext(SESSION_ID);
    expect(context.summary).toBe(VALID);
    expect(context.summaryThroughSeq).toBe(2);
    expect(context.rows.map((row) => row.seq)).toEqual([3, 4]);
    expect(ledger.record).toHaveBeenCalledWith("1.1.1.1", SESSION_ID, {
      inputTokens: 50,
      outputTokens: 20,
    });
  });

  it("runs at most three passes and respects the fold limit", async () => {
    const store = createSessionStore({ dbPath: ":memory:" });
    const summarizer = makeSummarizer();
    await seedTurns(store, 6);
    const service = makeService({
      store,
      summarizer,
      ledger: makeLedger(),
      config: { ...CONFIG, compactionMaxFoldTokens: 70 },
    });

    await service.maybeCompact(SESSION_ID, "1.1.1.1");

    expect(summarizer.summarize).toHaveBeenCalledTimes(3);
    expect((await store.loadModelContext(SESSION_ID)).summaryThroughSeq).toBe(6);
  });

  it("rejects an unusable summary and retries at most three times", async () => {
    const store = createSessionStore({ dbPath: ":memory:" });
    const summarizer = makeSummarizer({
      text: VALID,
      finishReason: "length",
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    await seedTurns(store, 4);
    const service = makeService({ store, summarizer, ledger: makeLedger() });

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await service.maybeCompact(SESSION_ID, "1.1.1.1");
    }

    expect(summarizer.summarize).toHaveBeenCalledTimes(3);
    const context = await store.loadModelContext(SESSION_ID);
    expect(context.summary).toBeNull();
    expect(context.summaryThroughSeq).toBe(0);
  });

  it("resets the failure budget after a success", async () => {
    const store = createSessionStore({ dbPath: ":memory:" });
    const summarizer = makeSummarizer();
    summarizer.summarize
      .mockResolvedValueOnce({ text: VALID, finishReason: "length" })
      .mockResolvedValueOnce({ text: VALID, finishReason: "length" })
      .mockResolvedValueOnce({ text: VALID, finishReason: "stop" })
      .mockResolvedValueOnce({ text: VALID, finishReason: "length" });
    await seedTurns(store, 4);
    const service = makeService({ store, summarizer, ledger: makeLedger() });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await service.maybeCompact(SESSION_ID, "1.1.1.1");
    }

    // A success resets the counter, so the next turn compacts again even
    // after two failures. Add enough history to cross the trigger again.
    await seedTurns(store, 2);
    await service.maybeCompact(SESSION_ID, "1.1.1.1");

    expect(summarizer.summarize).toHaveBeenCalledTimes(4);
  });

  it("discards a summary when the cursor moved", async () => {
    const base = createSessionStore({ dbPath: ":memory:" });
    const store = {
      ...base,
      saveSummary: vi.fn(async () => false),
    } satisfies SessionStore;
    const summarizer = makeSummarizer();
    await seedTurns(base, 2);
    const service = makeService({ store, summarizer, ledger: makeLedger() });

    await service.maybeCompact(SESSION_ID, "1.1.1.1");

    expect(summarizer.summarize).toHaveBeenCalledTimes(1);
    expect((await base.loadModelContext(SESSION_ID)).summary).toBeNull();
  });

  it("skips without counting a failure when the budget has no headroom", async () => {
    const store = createSessionStore({ dbPath: ":memory:" });
    const summarizer = makeSummarizer();
    const ledger = makeLedger(false);
    await seedTurns(store, 4);
    const service = makeService({ store, summarizer, ledger });

    await service.maybeCompact(SESSION_ID, "1.1.1.1");
    expect(summarizer.summarize).not.toHaveBeenCalled();

    ledger.hasHeadroom.mockResolvedValue(true);
    await service.maybeCompact(SESSION_ID, "1.1.1.1");
    expect(summarizer.summarize).toHaveBeenCalledTimes(1);
  });

  it("honours the kill switch", async () => {
    const store = createSessionStore({ dbPath: ":memory:" });
    const summarizer = makeSummarizer();
    await seedTurns(store, 4);
    const service = makeService({
      store,
      summarizer,
      ledger: makeLedger(),
      config: { ...CONFIG, compactionEnabled: false },
    });

    await service.maybeCompact(SESSION_ID, "1.1.1.1");

    expect(summarizer.summarize).not.toHaveBeenCalled();
  });

  it("does not wait for an active run and re-checks once", async () => {
    const store = createSessionStore({ dbPath: ":memory:" });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const summarize = vi.fn(async () => {
      await gate;
      return { text: VALID, finishReason: "stop" };
    });
    await seedTurns(store, 2);
    const service = makeService({
      store,
      summarizer: { summarize } as unknown as Summarizer,
      ledger: makeLedger(),
    });

    const first = service.maybeCompact(SESSION_ID, "1.1.1.1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    let secondSettled = false;
    const second = service.maybeCompact(SESSION_ID, "1.1.1.1").then(() => {
      secondSettled = true;
    });
    await second;

    expect(secondSettled).toBe(true);
    expect(summarize).toHaveBeenCalledTimes(1);

    release();
    await first;
  });

  it("never logs message or summary text", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = createSessionStore({ dbPath: ":memory:" });
    const secret = "SECRET-CONTENT";
    await seedTurns(store, 2, `${secret} ${CONTENT}`);
    const summarizer = makeSummarizer({
      text: "## What was discussed\nA visitor asked.",
      finishReason: "stop",
    });
    const service = makeService({ store, summarizer, ledger: makeLedger() });

    await service.maybeCompact(SESSION_ID, "1.1.1.1");

    const lines = [...log.mock.calls, ...warn.mock.calls]
      .flat()
      .map(String)
      .join("\n");
    expect(lines).not.toContain(secret);
    expect(lines).not.toContain("A visitor asked.");
  });

  it("never rejects when the store fails", async () => {
    const store = {
      ...createSessionStore({ dbPath: ":memory:" }),
      loadModelContext: vi.fn(async () => {
        throw new Error("store down");
      }),
    } satisfies SessionStore;
    const service = makeService({
      store,
      summarizer: makeSummarizer(),
      ledger: makeLedger(),
    });

    await expect(
      service.maybeCompact(SESSION_ID, "1.1.1.1"),
    ).resolves.toBeUndefined();
  });
});
