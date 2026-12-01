// One place for how fast text is revealed on screen: the welcome greeting,
// streamed assistant answers, and question prompts all use this pace. It is
// derived from elapsed wall-clock time instead of one timer per character, so
// browsers that throttle timers in hidden tabs (roughly once a second, and once
// a minute after five minutes hidden) catch up in one tick instead of crawling
// and replaying on return.
export const TEXT_REVEAL_MS_PER_CHARACTER = 4;

// How long each option waits after the previous one while a question's options
// arrive one by one.
export const QUESTION_OPTION_STAGGER_MS = 90;

export function revealedCharacterCount(
  elapsedMs: number,
  totalLength: number,
  delayMs: number = TEXT_REVEAL_MS_PER_CHARACTER,
): number {
  if (elapsedMs <= 0 || totalLength <= 0 || delayMs <= 0) {
    return 0;
  }
  return Math.min(totalLength, Math.floor(elapsedMs / delayMs));
}
