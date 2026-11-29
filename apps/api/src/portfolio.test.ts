import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPortfolioProjects } from "./portfolio.js";

const dir = mkdtempSync(join(tmpdir(), "portfolio-artifact-"));
const artifactPath = join(dir, "portfolio.json");

const validArtifact = {
  version: 1,
  projects: [
    {
      id: "demo",
      name: "Demo",
      summary: "A demo project",
      stack: ["TypeScript"],
      highlights: ["Does something useful"],
      links: { repo: "https://github.com/example/demo" },
      featured: true,
    },
  ],
};

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("loadPortfolioProjects", () => {
  it("returns parsed projects from a valid artifact", () => {
    writeFileSync(artifactPath, JSON.stringify(validArtifact));

    expect(loadPortfolioProjects(artifactPath)).toMatchObject([
      { id: "demo", featured: true },
    ]);
  });

  it("disables the tool when the artifact has not been generated", () => {
    expect(loadPortfolioProjects(join(dir, "missing.json"))).toBeUndefined();
    expect(console.warn).toHaveBeenCalledOnce();
  });

  it("disables the tool when the artifact is malformed", () => {
    writeFileSync(artifactPath, "{ not json");

    expect(loadPortfolioProjects(artifactPath)).toBeUndefined();
    expect(console.error).toHaveBeenCalledOnce();
  });

  it("disables the tool when the artifact has no projects", () => {
    writeFileSync(artifactPath, JSON.stringify({ version: 1, projects: [] }));

    expect(loadPortfolioProjects(artifactPath)).toBeUndefined();
  });
});
