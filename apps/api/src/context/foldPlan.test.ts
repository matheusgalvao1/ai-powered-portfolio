import { describe, expect, it } from "vitest";
import { planFold } from "./foldPlan.js";
import type { Turn } from "./turns.js";

function turn(seq: number, tokens: number): Turn {
  return {
    startSeq: seq,
    endSeq: seq + 1,
    rows: [],
    tokens,
  };
}

const options = { targetTokens: 50, minVerbatimTurns: 2, maxFoldTokens: 1_000 };

describe("planFold", () => {
  it("folds the oldest turns until the target is reached", () => {
    const turns = [turn(1, 20), turn(3, 20), turn(5, 20), turn(7, 20)];
    const plan = planFold(turns, 0, options);

    expect(plan?.fold.map((entry) => entry.startSeq)).toEqual([1, 3]);
    expect(plan?.throughSeq).toBe(4);
  });

  it("never folds past the verbatim floor", () => {
    const turns = [turn(1, 20), turn(3, 20), turn(5, 20), turn(7, 20), turn(9, 20)];
    const plan = planFold(turns, 0, { ...options, targetTokens: 0 });

    expect(plan?.fold).toHaveLength(3);
    expect(plan?.throughSeq).toBe(6);
  });

  it("stops a batch at the fold limit", () => {
    const turns = [turn(1, 20), turn(3, 20), turn(5, 20), turn(7, 20), turn(9, 20)];
    const plan = planFold(turns, 0, {
      targetTokens: 0,
      minVerbatimTurns: 2,
      maxFoldTokens: 50,
    });

    expect(plan?.fold).toHaveLength(2);
    expect(plan?.throughSeq).toBe(4);
  });

  it("takes the first candidate even when it alone exceeds the limit", () => {
    const turns = [turn(1, 100), turn(3, 20), turn(5, 20)];
    const plan = planFold(turns, 0, {
      targetTokens: 10,
      minVerbatimTurns: 1,
      maxFoldTokens: 50,
    });

    expect(plan?.fold).toHaveLength(1);
    expect(plan?.throughSeq).toBe(2);
  });

  it("returns null when nothing is foldable", () => {
    expect(planFold([turn(1, 20), turn(3, 20)], 0, options)).toBeNull();
    expect(planFold([], 0, options)).toBeNull();
  });

  it("does nothing when the target is already met", () => {
    expect(
      planFold([turn(1, 20), turn(3, 20), turn(5, 20)], 0, {
        ...options,
        targetTokens: 1_000,
      }),
    ).toBeNull();
  });
});
