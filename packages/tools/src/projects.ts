import { z } from "zod";

// The project allow list is curated rather than scraped at request time:
// `scripts/sync-github.ts` merges the list in `scripts/projects.config.ts` with
// public GitHub metadata into the artifact that `sync:content` folds into the
// searchable corpus. These schemas are the shared contract between the two
// scripts, the corpus builder, and the tests.
export const portfolioProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  summary: z.string().min(1),
  // Optional: only when it adds information beyond "this is my project".
  role: z.string().min(1).optional(),
  stack: z.array(z.string().min(1)),
  // Transferable capabilities the project demonstrates, so a question about a
  // technology Matheus has not used can still find the closest analogue.
  concepts: z.array(z.string().min(1)).optional(),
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

// Throws on malformed input; the caller decides whether a broken artifact
// should fail the sync or only leave projects out of the corpus.
export function parsePortfolioArtifact(raw: string): PortfolioProject[] {
  return portfolioArtifactSchema.parse(JSON.parse(raw)).projects;
}
