import { describe, expect, it } from "vitest";
import { estimateTokens, summaryTokens } from "./estimate.js";

describe("estimateTokens", () => {
  it("rounds text up and adds message framing", () => {
    expect(estimateTokens("abcd")).toBe(6);
    expect(estimateTokens("a".repeat(35))).toBe(14);
  });

  it("charges framing even for empty text", () => {
    expect(estimateTokens("")).toBe(4);
  });

  it("treats a missing summary as zero", () => {
    expect(summaryTokens(null)).toBe(0);
    expect(summaryTokens("")).toBe(0);
    expect(summaryTokens("abcd")).toBe(6);
  });
});
