import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolModule } from "./types.js";

// Projects are curated, not scraped at request time: `scripts/sync-github.ts`
// merges the allow list in `scripts/projects.config.ts` with public GitHub
// metadata into this artifact at release time. Tool answers therefore come
// from a reviewable source, the same rule the knowledge base already follows —
// a repo description can never drift from what the assistant claims.
export const portfolioProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  summary: z.string().min(1),
  // Optional: only when it adds information beyond "this is my project".
  role: z.string().min(1).optional(),
  stack: z.array(z.string().min(1)),
  highlights: z.array(z.string().min(1)),
  links: z.object({
    repo: z.string().url().optional(),
    demo: z.string().url().optional(),
  }),
  featured: z.boolean(),
});

export type PortfolioProject = z.infer<typeof portfolioProjectSchema>;

export const portfolioArtifactSchema = z.object({
  version: z.literal(1),
  projects: z.array(portfolioProjectSchema),
});

// Small enough that the full list would fit in a prompt, but the point of the
// tool is a focused answer: five is usually enough to illustrate a skill.
const MAX_LIMIT = 10;
const DEFAULT_LIMIT = 5;

const inputSchema = z.object({
  skill: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
});

const definition: ToolDefinition = {
  name: "list_projects",
  description:
    "List a few of Matheus's projects, optionally filtered by a skill or technology. " +
    "Use it when someone asks what he has built, wants examples of his work, or asks " +
    "whether he has experience with a specific technology. Returns a summary, stack, " +
    "highlights and links for each project.",
  uiLabel: "Reviewing projects",
  guidance:
    "### list_projects\n\n" +
    "- Use list_projects when someone asks what Matheus has built, wants examples " +
    "of his work, or asks whether he has experience with a specific technology; " +
    "pass `skill` for that technology. If it returns no match, say you do not " +
    "have a project that matches instead of guessing. Do not list every project " +
    "unprompted.\n\n",
  order: 20,
  inputSchema,
};

// Match on the fields a question about experience could reasonably refer to.
// Deliberately substring-only: no alias table, so "k8s" does not match
// "Kubernetes" until real questions show the misses are worth fixing.
function mentions(project: PortfolioProject, needle: string): boolean {
  const fields = [
    project.name,
    project.summary,
    project.role ?? "",
    ...project.stack,
    ...project.highlights,
  ];

  return fields.some((field) => field.toLowerCase().includes(needle));
}

export function createProjectsModule(
  projects: PortfolioProject[],
): ToolModule {
  return {
    definition,
    create: (_context: ToolContext) => ({
      ...definition,
      execute: (rawInput) => {
        const { skill, limit = DEFAULT_LIMIT } = inputSchema.parse(
          rawInput ?? {},
        );
        const needle = skill?.toLowerCase();

        // Artifact order is already curated (featured first), so filtering and
        // slicing preserves the intended ranking.
        const matches = projects.filter(
          (project) => needle === undefined || mentions(project, needle),
        );

        return {
          query: skill ?? null,
          totalMatches: matches.length,
          projects: matches.slice(0, limit).map((project) => ({
            id: project.id,
            name: project.name,
            summary: project.summary,
            stack: project.stack,
            highlights: project.highlights,
            links: project.links,
          })),
        };
      },
    }),
  };
}

// Throws on malformed input; the caller decides whether a broken artifact
// should fail startup or only disable the tool.
export function parsePortfolioArtifact(raw: string): PortfolioProject[] {
  return portfolioArtifactSchema.parse(JSON.parse(raw)).projects;
}
