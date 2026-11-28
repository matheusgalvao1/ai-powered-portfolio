// The welcome line is cosmetic, so its progress is derived from elapsed
// wall-clock time instead of one timer per character. Browsers throttle
// timers to roughly once a second in hidden tabs (and once a minute after
// five minutes hidden), so a per-character timer would crawl and replay on
// return. With elapsed time, a single throttled tick catches the reveal up.
export const TYPEWRITER_CHARACTER_DELAY_MS = 15;

export function revealedCharacterCount(
  elapsedMs: number,
  totalLength: number,
  delayMs: number = TYPEWRITER_CHARACTER_DELAY_MS,
): number {
  if (elapsedMs <= 0 || totalLength <= 0 || delayMs <= 0) {
    return 0;
  }
  return Math.min(totalLength, Math.floor(elapsedMs / delayMs));
}
