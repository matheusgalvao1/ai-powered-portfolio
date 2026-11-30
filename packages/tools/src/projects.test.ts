import { describe, expect, it } from "vitest";
import {
  parsePortfolioArtifact,
  portfolioArtifactSchema,
  type PortfolioProject,
} from "./projects.js";

const PROJECT: PortfolioProject = {
  id: "demo",
  name: "Demo",
  summary: "A demo project",
  stack: ["TypeScript"],
  highlights: ["Does something useful"],
  links: { repo: "https://github.com/example/demo" },
  featured: false,
};

function artifact(projects: PortfolioProject[]) {
  return JSON.stringify({ version: 1, projects });
}

describe("portfolioArtifactSchema", () => {
  it("accepts a valid artifact", () => {
    expect(portfolioArtifactSchema.parse(JSON.parse(artifact([PROJECT])))).toEqual(
      { version: 1, projects: [PROJECT] },
    );
  });

  it("rejects a missing summary and a malformed link", () => {
    expect(() =>
      portfolioArtifactSchema.parse({
        version: 1,
        projects: [{ ...PROJECT, summary: "" }],
      }),
    ).toThrow();
    expect(() =>
      portfolioArtifactSchema.parse({
        version: 1,
        projects: [{ ...PROJECT, links: { repo: "not-a-url" } }],
      }),
    ).toThrow();
  });

  it("parses the artifact into projects", () => {
    expect(parsePortfolioArtifact(artifact([PROJECT]))).toEqual([PROJECT]);
  });
});
