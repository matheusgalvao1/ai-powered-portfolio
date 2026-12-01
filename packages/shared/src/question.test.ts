import { describe, expect, it } from "vitest";
import { optionLetter, resolveQuestionReply } from "./question.js";

const OPTIONS = ["Portfolio", "Tooling", "Both of them"];

describe("resolveQuestionReply", () => {
  it("picks an option by its text, ignoring case and outer spaces", () => {
    expect(resolveQuestionReply(OPTIONS, "  tooling ")).toEqual({
      kind: "option",
      option: "Tooling",
    });
  });

  it("picks an option by its letter, with or without punctuation", () => {
    for (const reply of ["b", "B", "B.", "b)", " B "]) {
      expect(resolveQuestionReply(OPTIONS, reply)).toEqual({
        kind: "option",
        option: "Tooling",
      });
    }
  });

  it("treats a letter beyond the options as the visitor's own words", () => {
    // D is the Other row on a three-option card.
    expect(resolveQuestionReply(OPTIONS, "D")).toEqual({ kind: "other" });
    expect(resolveQuestionReply(OPTIONS, "Z")).toEqual({ kind: "other" });
  });

  it("treats anything else as the visitor's own words", () => {
    for (const reply of ["Show me your CV", "B and C", "AB", "1", "B!", ""]) {
      expect(resolveQuestionReply(OPTIONS, reply)).toEqual({ kind: "other" });
    }
  });

  it("prefers an option's text over a letter", () => {
    expect(resolveQuestionReply(["B", "A"], "a")).toEqual({
      kind: "option",
      option: "A",
    });
  });
});

describe("optionLetter", () => {
  it("letters options from A", () => {
    expect([0, 1, 4].map(optionLetter)).toEqual(["A", "B", "E"]);
  });
});
