import { describe, expect, it } from "vitest";
import {
  createProjectsModule,
  parsePortfolioArtifact,
  type PortfolioProject,
} from "./projects.js";
import { createToolRegistry } from "./registry.js";
import type { RegisteredTool } from "./types.js";

const CONTEXT = { sessionId: "test-session", clientKey: "test-client" };
const listProjects = (projects: PortfolioProject[]) =>
  createProjectsModule(projects).create(CONTEXT);

function project(overrides: Partial<PortfolioProject> = {}): PortfolioProject {
  return {
    id: "demo",
    name: "Demo",
    summary: "A demo project",
    stack: ["TypeScript"],
    highlights: ["Does something useful"],
    links: { repo: "https://github.com/example/demo" },
    featured: false,
    ...overrides,
  };
}

type Listed = {
  query: string | null;
  totalMatches: number;
  projects: Array<{ id: string; name: string }>;
};

async function list(
  tool: RegisteredTool,
  input: unknown = {},
): Promise<Listed> {
  return (await tool.execute(input)) as Listed;
}

const projects = [
  project({ id: "alpha", name: "Alpha", stack: ["Kubernetes"], featured: true }),
  project({ id: "beta", name: "Beta", summary: "A note-taking app" }),
  project({ id: "gamma", name: "Gamma", highlights: ["Ships on Fly.io"] }),
];

describe("list_projects", () => {
  it("returns projects in artifact order when unfiltered", async () => {
    const result = await list(listProjects(projects));

    expect(result.query).toBeNull();
    expect(result.totalMatches).toBe(3);
    expect(result.projects.map((entry) => entry.id)).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
  });

  it("filters by skill across name, summary, stack and highlights", async () => {
    const tool = listProjects(projects);

    expect((await list(tool, { skill: "kubernetes" })).projects).toMatchObject([
      { id: "alpha" },
    ]);
    expect((await list(tool, { skill: "note-taking" })).projects).toMatchObject([
      { id: "beta" },
    ]);
    expect((await list(tool, { skill: "fly.io" })).projects).toMatchObject([
      { id: "gamma" },
    ]);
  });

  it("is case-insensitive", async () => {
    const tool = listProjects(projects);

    expect((await list(tool, { skill: "KUBERNETES" })).totalMatches).toBe(1);
  });

  it("reports no matches instead of inventing projects", async () => {
    const result = await list(listProjects(projects), {
      skill: "cobol",
    });

    expect(result.totalMatches).toBe(0);
    expect(result.projects).toEqual([]);
  });

  it("caps the returned projects but reports the true match count", async () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      project({ id: `p${index}`, name: `Project ${index}`, stack: ["Go"] }),
    );

    const result = await list(listProjects(many), {
      skill: "go",
      limit: 2,
    });

    expect(result.totalMatches).toBe(8);
    expect(result.projects).toHaveLength(2);
  });

  it("rejects an out-of-range limit and an empty skill", () => {
    const tool = listProjects(projects);

    expect(() => tool.execute({ limit: 0 })).toThrow();
    expect(() => tool.execute({ limit: 11 })).toThrow();
    expect(() => tool.execute({ skill: "   " })).toThrow();
  });

  it("omits internal fields from the tool result", async () => {
    const result = (await list(listProjects(projects), {
      skill: "alpha",
    })) as unknown as { projects: Array<Record<string, unknown>> };

    expect(result.projects[0]).not.toHaveProperty("featured");
  });

  it("publishes the input schema the provider consumes", () => {
    const [spec] = createToolRegistry([listProjects(projects)]).specs();

    expect(spec?.name).toBe("list_projects");
    expect(spec?.inputJsonSchema).toMatchObject({ type: "object" });
  });
});

describe("parsePortfolioArtifact", () => {
  it("returns the validated projects", () => {
    const parsed = parsePortfolioArtifact(
      JSON.stringify({ version: 1, projects: [project()] }),
    );

    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.id).toBe("demo");
  });

  it("rejects another artifact version", () => {
    expect(() =>
      parsePortfolioArtifact(JSON.stringify({ version: 2, projects: [] })),
    ).toThrow();
  });

  it("rejects a project without a summary", () => {
    expect(() =>
      parsePortfolioArtifact(
        JSON.stringify({
          version: 1,
          projects: [{ ...project(), summary: "" }],
        }),
      ),
    ).toThrow();
  });
});
