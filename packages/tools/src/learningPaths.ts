import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolModule } from "./types.js";

// The catalogue is a generated artifact, not source: `scripts/sync-learning-
// paths.ts` copies it from the private portfolio-content repository into
// knowledge/learning-paths.json (gitignored, copied into the API image). Tools
// read it from memory and return projections, so a path's full text never
// enters a prompt unless the model asks for that specific path.
const courseSchema = z.object({
  title: z.string().min(1),
  prodLink: z.string().url(),
  summary: z.string().min(1),
  whatWasBuilt: z.string().min(1),
  practiceTypes: z.array(z.string()),
  tools: z.array(z.string()),
});

const pathSchema = z.object({
  title: z.string().min(1),
  prodLink: z.string().url(),
  level: z.string().min(1),
  targetJob: z.string().min(1),
  summary: z.string().min(1),
  whatWasBuilt: z.string().min(1),
  topics: z.array(z.string()),
  tools: z.array(z.string()),
  courses: z.array(courseSchema),
});

export type LearningPathCourse = {
  title: string;
  url: string;
  summary: string;
  whatWasBuilt: string;
  practiceTypes: string[];
  tools: string[];
};

export type LearningPath = {
  // Stable slug from the public URL, e.g. "fastapi-essentials-for-python-developers".
  id: string;
  title: string;
  url: string;
  level: string;
  targetJob: string;
  // From the "DEPRECATED " title prefix in the export. Deprecated paths are
  // still fetchable by id but hidden from the default list.
  status: "live" | "deprecated";
  summary: string;
  whatWasBuilt: string;
  topics: string[];
  tools: string[];
  courseCount: number;
  courses: LearningPathCourse[];
};

const LIST_LIMIT_DEFAULT = 8;
const LIST_LIMIT_MAX = 25;
const DESCRIPTION_MAX = 180;

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function truncate(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }

  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > max / 2 ? lastSpace : max).trimEnd()}…`;
}

export function parseLearningPaths(raw: string): LearningPath[] {
  return (z.array(pathSchema).parse(JSON.parse(raw)) as z.infer<
    typeof pathSchema
  >[])
    .map((path) => {
      const deprecated = /^deprecated\s+/i.test(path.title);
      const title = path.title.replace(/^deprecated\s+/i, "").trim();
      const id =
        slugify(path.prodLink.split("/").filter(Boolean).at(-1) ?? "") ||
        slugify(title);

      return {
        id,
        title,
        url: path.prodLink,
        level: path.level,
        targetJob: path.targetJob,
        status: deprecated ? ("deprecated" as const) : ("live" as const),
        summary: path.summary,
        whatWasBuilt: path.whatWasBuilt,
        topics: path.topics,
        tools: path.tools,
        courseCount: path.courses.length,
        courses: path.courses.map((course) => ({
          title: course.title,
          url: course.prodLink,
          summary: course.summary,
          whatWasBuilt: course.whatWasBuilt,
          practiceTypes: course.practiceTypes,
          tools: course.tools,
        })),
      };
    });
}

// Everything the model can match a free-text query against: path level text,
// topics, tools and the authored course copy, not just the title.
function bodyText(path: LearningPath): string {
  return [
    path.title,
    path.level,
    path.targetJob,
    path.summary,
    path.whatWasBuilt,
    ...path.topics,
    ...path.tools,
    ...path.courses.flatMap((course) => [
      course.title,
      course.summary,
      course.whatWasBuilt,
      ...course.tools,
    ]),
  ]
    .join(" ")
    .toLowerCase();
}

// Titles and topics are stronger signals than prose, so a query mentioning
// "LangChain" ranks the LangChain paths above one that merely passes through it.
function score(path: LearningPath, tokens: string[], body: string): number {
  const title = path.title.toLowerCase();
  const topics = path.topics.join(" ").toLowerCase();
  const tools = path.tools.join(" ").toLowerCase();

  return tokens.reduce((sum, token) => {
    return (
      sum +
      (title.includes(token) ? 4 : 0) +
      (topics.includes(token) ? 2 : 0) +
      (tools.includes(token) ? 2 : 0) +
      (body.includes(token) ? 1 : 0)
    );
  }, 0);
}

const listInputSchema = z.object({
  query: z.string().trim().min(1).optional(),
  level: z.enum(["beginner", "intermediate", "advanced"]).optional(),
  targetJob: z.string().trim().min(1).optional(),
  tool: z.string().trim().min(1).optional(),
  includeDeprecated: z.boolean().optional(),
  limit: z.number().int().min(1).max(LIST_LIMIT_MAX).optional(),
});

const detailsInputSchema = z.object({
  pathId: z.string().trim().min(1),
});

function resolvePath(
  paths: LearningPath[],
  value: string,
): LearningPath | undefined {
  const needle = value
    .trim()
    .toLowerCase()
    .replace(/^deprecated\s+/i, "");

  return (
    paths.find((path) => path.id.toLowerCase() === needle) ??
    paths.find((path) => path.title.toLowerCase() === needle) ??
    paths.find(
      (path) =>
        path.title.toLowerCase().replace(/[^a-z0-9]+/g, " ") ===
        needle.replace(/[^a-z0-9]+/g, " "),
    )
  );
}

const listDefinition: ToolDefinition = {
  name: "list_learning_paths",
  description:
    "List the learning paths Matheus designed and wrote for CodeSignal, optionally " +
    "filtered by a free-text query or by level, target job and tool. Returns a " +
    "compact index: title, level, target job, course count, short description, " +
    "topics and public link. Use get_learning_path_details for the full path.",
  uiLabel: "Reviewing learning paths",
  guidance:
    "### list_learning_paths\n\n" +
    "- Use list_learning_paths when someone asks what Matheus has taught, what " +
    "curriculum he designed, or whether a topic appears in his teaching. Learning " +
    "paths are CodeSignal curriculum he authored: describe them as teaching " +
    "material he designed and wrote, not as client projects, and never claim " +
    "learner outcomes, completion numbers, or ratings. Do not enumerate paths " +
    "unless the question needs it.\n\n",
  order: 30,
  inputSchema: listInputSchema,
};

const detailsDefinition: ToolDefinition = {
  name: "get_learning_path_details",
  description:
    "Return one CodeSignal learning path in full: what it teaches, what learners " +
    "build, its topics and tools, and every course with its summary and link. Use " +
    "the id from list_learning_paths, and only when that specific path matters to " +
    "the question.",
  uiLabel: "Reading a learning path",
  guidance:
    "### get_learning_path_details\n\n" +
    "- Use get_learning_path_details with an id from list_learning_paths to read " +
    "one path in full, including its courses. Do not read paths the visitor did " +
    "not ask about.\n\n",
  order: 40,
  inputSchema: detailsInputSchema,
};

export function createListLearningPathsModule(
  paths: LearningPath[],
): ToolModule {
  return {
    definition: listDefinition,
    create: (_context: ToolContext) => ({
      ...listDefinition,
      execute: (rawInput) => {
        const input = listInputSchema.parse(rawInput ?? {});
        const tokens =
          input.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
        const targetJob = input.targetJob?.toLowerCase();
        const tool = input.tool?.toLowerCase();

        const matches = paths
          .filter((path) => {
            if (!input.includeDeprecated && path.status === "deprecated") {
              return false;
            }
            if (input.level && path.level.toLowerCase() !== input.level) {
              return false;
            }
            if (
              targetJob &&
              !path.targetJob.toLowerCase().includes(targetJob)
            ) {
              return false;
            }
            if (
              tool &&
              !path.tools.some((entry) => entry.toLowerCase().includes(tool))
            ) {
              return false;
            }
            const body = bodyText(path);
            return tokens.every((token) => body.includes(token));
          })
          .map((path) => ({ path, score: score(path, tokens, bodyText(path)) }))
          .sort((left, right) => {
            if (right.score !== left.score) {
              return right.score - left.score;
            }
            return left.path.title.localeCompare(right.path.title);
          });

        return {
          query: input.query ?? null,
          totalMatches: matches.length,
          returned: Math.min(matches.length, input.limit ?? LIST_LIMIT_DEFAULT),
          paths: matches
            .slice(0, input.limit ?? LIST_LIMIT_DEFAULT)
            .map(({ path }) => ({
              id: path.id,
              title: path.title,
              level: path.level,
              targetJob: path.targetJob,
              status: path.status,
              courseCount: path.courseCount,
              description: truncate(path.summary, DESCRIPTION_MAX),
              topics: path.topics.slice(0, 8),
              url: path.url,
            })),
        };
      },
    }),
  };
}

export function createGetLearningPathDetailsModule(
  paths: LearningPath[],
): ToolModule {
  return {
    definition: detailsDefinition,
    create: (_context: ToolContext) => ({
      ...detailsDefinition,
      execute: (rawInput) => {
        const { pathId } = detailsInputSchema.parse(rawInput ?? {});
        const path = resolvePath(paths, pathId);

        if (!path) {
          return {
            found: false,
            message:
              "No learning path matches that id. Call list_learning_paths to find the right one.",
          };
        }

        return { found: true, path };
      },
    }),
  };
}
