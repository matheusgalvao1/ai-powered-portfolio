import { describe, expect, it } from "vitest";
import {
  revealedCharacterCount,
  TYPEWRITER_CHARACTER_DELAY_MS,
} from "./typewriter.js";

describe("revealedCharacterCount", () => {
  it("reveals one character per delay", () => {
    expect(revealedCharacterCount(0, 100)).toBe(0);
    expect(revealedCharacterCount(TYPEWRITER_CHARACTER_DELAY_MS - 1, 100)).toBe(0);
    expect(revealedCharacterCount(TYPEWRITER_CHARACTER_DELAY_MS, 100)).toBe(1);
    expect(revealedCharacterCount(TYPEWRITER_CHARACTER_DELAY_MS * 10, 100)).toBe(10);
  });

  it("stops at the total length", () => {
    expect(revealedCharacterCount(TYPEWRITER_CHARACTER_DELAY_MS * 500, 100)).toBe(
      100,
    );
  });

  it("catches up after a throttled hidden-tab tick", () => {
    // Hidden tabs throttle timers to roughly once a second, so a single tick
    // must reveal everything that elapsed time allows instead of one char.
    expect(revealedCharacterCount(1_000, 220)).toBe(66);
    expect(revealedCharacterCount(60_000, 220)).toBe(220);
  });

  it("handles empty and non-positive inputs", () => {
    expect(revealedCharacterCount(1_000, 0)).toBe(0);
    expect(revealedCharacterCount(-5, 100)).toBe(0);
    expect(revealedCharacterCount(1_000, 100, 0)).toBe(0);
  });
});
