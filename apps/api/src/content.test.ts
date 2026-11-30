import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { loadContent } from "./content.js";

const directory = mkdtempSync(join(tmpdir(), "content-test-"));

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

const DOCUMENT = {
  id: "projects/demo",
  collection: "projects",
  title: "Demo",
  summary: "A demo project",
  tags: ["TypeScript"],
  aliases: [],
  sections: [{ id: "overview", heading: "Overview", text: "Demo." }],
};

function write(name: string, contents: string): string {
  const path = join(directory, name);
  writeFileSync(path, contents);
  return path;
}

describe("loadContent", () => {
  it("loads a valid corpus", () => {
    const path = write(
      "valid.json",
      JSON.stringify({ version: 1, documents: [DOCUMENT] }),
    );

    expect(loadContent(path)).toEqual([DOCUMENT]);
  });

  it("returns undefined when the file is missing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(loadContent(join(directory, "missing.json"))).toBeUndefined();
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("returns undefined for an empty corpus", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const path = write("empty.json", JSON.stringify({ version: 1, documents: [] }));
      expect(loadContent(path)).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it("returns undefined for malformed content", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const path = write("invalid.json", JSON.stringify({ version: 1, documents: [{ id: "" }] }));
      expect(loadContent(path)).toBeUndefined();
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
