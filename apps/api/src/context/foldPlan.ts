import type { Turn } from "./turns.js";

export type FoldPlan = {
  fold: Turn[];
  // End of the last folded turn: always a turn boundary.
  throughSeq: number;
};

// Choose the oldest turns to fold into the summary. The newest
// minVerbatimTurns are never candidates, the batch stays within maxFoldTokens
// once it has at least one turn, and folding stops as soon as the remaining
// history plus the current summary is at or below the target. Returns null
// when there is nothing foldable.
export function planFold(
  turns: readonly Turn[],
  summaryTokens: number,
  options: {
    targetTokens: number;
    minVerbatimTurns: number;
    maxFoldTokens: number;
  },
): FoldPlan | null {
  const candidateCount = Math.max(0, turns.length - options.minVerbatimTurns);
  const candidates = turns.slice(0, candidateCount);

  let remainingTokens =
    summaryTokens + turns.reduce((total, turn) => total + turn.tokens, 0);
  const fold: Turn[] = [];
  let foldedTokens = 0;

  for (const turn of candidates) {
    if (remainingTokens <= options.targetTokens) {
      break;
    }
    // The first candidate is always taken, even when it alone is larger than
    // the batch limit; otherwise the pass could never make progress.
    if (fold.length > 0 && foldedTokens + turn.tokens > options.maxFoldTokens) {
      break;
    }
    fold.push(turn);
    foldedTokens += turn.tokens;
    remainingTokens -= turn.tokens;
  }

  if (fold.length === 0) {
    return null;
  }

  return {
    fold,
    throughSeq: fold[fold.length - 1]!.endSeq,
  };
}
