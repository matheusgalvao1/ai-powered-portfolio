import { describe, expect, it } from "vitest";
import {
  createGetLearningPathDetailsModule,
  createListLearningPathsModule,
  parseLearningPaths,
  type LearningPath,
} from "./learningPaths.js";
import type { RegisteredTool } from "./types.js";

const CONTEXT = { sessionId: "test-session", clientKey: "test-client" };
const listPaths = (paths: LearningPath[]) =>
  createListLearningPathsModule(paths).create(CONTEXT);
const pathDetails = (paths: LearningPath[]) =>
  createGetLearningPathDetailsModule(paths).create(CONTEXT);

function path(overrides: Partial<LearningPath> = {}): LearningPath {
  return {
    id: "demo-path",
    title: "Demo Path",
    url: "https://codesignal.com/learn/paths/demo-path",
    level: "intermediate",
    targetJob: "Data Analyst",
    status: "live",
    summary: "A demo path.",
    whatWasBuilt: "Learners build a demo.",
    topics: ["Python"],
    tools: ["Python"],
    courseCount: 1,
    courses: [
      {
        title: "Demo Course",
        url: "https://codesignal.com/learn/courses/demo-course",
        summary: "A demo course.",
        whatWasBuilt: "Learners do a demo.",
        practiceTypes: ["coding"],
        tools: ["Python"],
      },
    ],
    ...overrides,
  };
}

const paths = [
  path({
    id: "langchain-python",
    title: "Talk to Your Documents with LangChain and Python",
    topics: ["retrieval augmented generation"],
    tools: ["LangChain", "Python"],
    level: "intermediate",
  }),
  path({
    id: "claude-code-data-viz",
    title: "AI-Assisted Data Visualization with Claude Code",
    tools: ["Claude Code", "Matplotlib"],
    level: "advanced",
    targetJob: "Data Analyst",
  }),
  path({
    id: "deprecated-sagemaker",
    title: "Managing ML Resources in SageMaker AI Console",
    status: "deprecated",
    topics: ["SageMaker"],
    level: "beginner",
  }),
  path({
    id: "agents-python",
    title: "OpenAI Agents SDK Mastery Journey in Python",
    targetJob: "Agentic AI Engineer",
    tools: ["OpenAI Agents SDK"],
    courses: [
      {
        title: "Agent Basics",
        url: "https://codesignal.com/learn/courses/agent-basics",
        summary: "Builds an agent that calls Claude Code from a tool.",
        whatWasBuilt: "Learners ship a small agent.",
        practiceTypes: ["coding"],
        tools: ["OpenAI Agents SDK"],
      },
    ],
  }),
];

type Listed = {
  totalMatches: number;
  returned: number;
  paths: Array<{ id: string; status: string; topics: string[] }>;
};

async function list(
  tool: RegisteredTool,
  input: unknown = {},
): Promise<Listed> {
  return (await tool.execute(input)) as Listed;
}

describe("list_learning_paths", () => {
  it("hides deprecated paths by default and can include them", async () => {
    const tool = listPaths(paths);

    expect((await list(tool)).paths.map((entry) => entry.id)).not.toContain(
      "deprecated-sagemaker",
    );

    const withDeprecated = await list(tool, { includeDeprecated: true });
    expect(withDeprecated.paths.map((entry) => entry.id)).toContain(
      "deprecated-sagemaker",
    );
  });

  it("filters on every query token across title, topics, tools and course copy", async () => {
    const tool = listPaths(paths);

    expect((await list(tool, { query: "langchain" })).paths).toMatchObject([
      { id: "langchain-python" },
    ]);
    // "retrieval augmented generation" only appears in the topics list.
    expect(
      (await list(tool, { query: "augmented generation" })).totalMatches,
    ).toBe(1);
    // Every token must match, so an unrelated extra word excludes everything.
    expect((await list(tool, { query: "langchain kubernetes" })).totalMatches).toBe(
      0,
    );
  });

  it("filters by level, target job and tool", async () => {
    const tool = listPaths(paths);

    expect((await list(tool, { level: "advanced" })).paths).toMatchObject([
      { id: "claude-code-data-viz" },
    ]);
    expect((await list(tool, { targetJob: "data analyst" })).totalMatches).toBe(2);
    expect((await list(tool, { tool: "matplotlib" })).paths).toMatchObject([
      { id: "claude-code-data-viz" },
    ]);
  });

  it("ranks title/topic matches above a passing mention", async () => {
    const ranked = await list(listPaths(paths), {
      query: "claude code",
    });

    // claude-code-data-viz matches in its title and tools; agents-python only
    // mentions Claude Code inside a course summary.
    expect(ranked.paths.map((entry) => entry.id)).toEqual([
      "claude-code-data-viz",
      "agents-python",
    ]);
  });

  it("caps results and reports the true match count", async () => {
    const result = await list(listPaths(paths), {
      limit: 1,
      includeDeprecated: true,
    });

    expect(result.totalMatches).toBe(4);
    expect(result.returned).toBe(1);
    expect(result.paths).toHaveLength(1);
  });

  it("rejects an unknown level and an out-of-range limit", () => {
    const tool = listPaths(paths);

    expect(() => tool.execute({ level: "expert" })).toThrow();
    expect(() => tool.execute({ limit: 0 })).toThrow();
    expect(() => tool.execute({ limit: 26 })).toThrow();
  });
});

describe("get_learning_path_details", () => {
  it("returns the full path by id", async () => {
    const tool = pathDetails(paths);
    const result = (await tool.execute({ pathId: "langchain-python" })) as {
      found: boolean;
      path: LearningPath;
    };

    expect(result.found).toBe(true);
    expect(result.path).toMatchObject({
      id: "langchain-python",
      level: "intermediate",
    });
    expect(result.path.courses).toHaveLength(1);
  });

  it("accepts a title and a loosely punctuated title", async () => {
    const tool = pathDetails(paths);

    expect(
      ((await tool.execute({
        pathId: "AI-Assisted Data Visualization with Claude Code",
      })) as { found: boolean }).found,
    ).toBe(true);
    expect(
      ((await tool.execute({
        pathId: "ai assisted data visualization with claude code",
      })) as { found: boolean }).found,
    ).toBe(true);
  });

  it("can fetch a deprecated path by id", async () => {
    const tool = pathDetails(paths);
    const result = (await tool.execute({ pathId: "deprecated-sagemaker" })) as {
      found: boolean;
      path: LearningPath;
    };

    expect(result.found).toBe(true);
    expect(result.path.status).toBe("deprecated");
  });

  it("returns a hint instead of failing for an unknown id", async () => {
    const tool = pathDetails(paths);
    const result = (await tool.execute({ pathId: "nope" })) as {
      found: boolean;
      message: string;
    };

    expect(result.found).toBe(false);
    expect(result.message).toContain("list_learning_paths");
  });
});

describe("parseLearningPaths", () => {
  it("normalises the export: slug id, stripped title, deprecation status", () => {
    const parsed = parseLearningPaths(
      JSON.stringify([
        {
          title: "DEPRECATED Managing ML Resources",
          prodLink:
            "https://codesignal.com/learn/paths/managing-ml-resources-in-sagemaker-ai-console",
          level: "intermediate",
          targetJob: "Data Engineer",
          summary: "A path.",
          whatWasBuilt: "Something.",
          topics: [],
          tools: [],
          courses: [
            {
              title: "A course",
              prodLink: "https://codesignal.com/learn/courses/a-course",
              summary: "A course.",
              whatWasBuilt: "Something.",
              practiceTypes: ["coding"],
              tools: [],
            },
          ],
        },
      ]),
    );

    expect(parsed[0]).toMatchObject({
      id: "managing-ml-resources-in-sagemaker-ai-console",
      title: "Managing ML Resources",
      status: "deprecated",
      courseCount: 1,
    });
  });

  it("rejects an entry missing a required field", () => {
    expect(() =>
      parseLearningPaths(JSON.stringify([{ title: "Incomplete" }])),
    ).toThrow();
  });
});
