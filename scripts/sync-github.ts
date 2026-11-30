import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  portfolioArtifactSchema,
  type PortfolioProject,
} from "@portfolio/tools";
import { projects as configuredProjects, type ProjectConfig } from "./projects.config.js";

// Generates knowledge/portfolio.json, the project artifact that `sync:content`
// folds into the searchable corpus. Runs at release time next to `sync:content`,
// so a project change ships with the deploy that carries it — never mid-conversation.
//
// Private repos are never fetched: their entry comes from projects.config.ts
// alone, which keeps the artifact reproducible with no credentials. Public
// repos need no token either; GITHUB_SYNC_TOKEN only raises the rate limit.
const token = process.env.GITHUB_SYNC_TOKEN?.trim();
const repoRootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = join(repoRootDir, "knowledge/portfolio.json");

type GitHubRepo = {
  description?: string | null;
  language?: string | null;
  topics?: string[] | null;
  homepage?: string | null;
};

async function fetchRepo(fullName: string): Promise<GitHubRepo> {
  const response = await fetch(`https://api.github.com/repos/${fullName}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "ai-powered-portfolio-sync",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  if (!response.ok) {
    // A renamed or deleted repo must fail the sync loudly instead of quietly
    // disappearing from the assistant's answers.
    throw new Error(
      `GitHub API returned ${response.status} for ${fullName}. Check the allow list in scripts/projects.config.ts.`,
    );
  }

  return (await response.json()) as GitHubRepo;
}

function resolveStack(
  config: ProjectConfig,
  metadata: GitHubRepo | undefined,
): string[] {
  if (config.stack) {
    return config.stack;
  }

  const fallback: Array<string | null | undefined> = [
    metadata?.language,
    ...(metadata?.topics ?? []),
  ];
  return fallback.filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0,
  );
}

function resolveLinks(
  config: ProjectConfig,
  metadata: GitHubRepo | undefined,
): PortfolioProject["links"] {
  // A private repo has no reachable page, so the entry is prose and demo only.
  if (config.visibility === "private") {
    return config.demoUrl ? { demo: config.demoUrl } : {};
  }

  const homepage = (config.demoUrl ?? metadata?.homepage ?? "").trim();
  return {
    repo: `https://github.com/${config.repo}`,
    ...(homepage ? { demo: homepage } : {}),
  };
}

function buildProject(
  config: ProjectConfig,
  metadata: GitHubRepo | undefined,
): PortfolioProject {
  const summary = config.summary ?? metadata?.description?.trim();
  if (!summary) {
    throw new Error(
      `No summary for ${config.repo}. Add one to scripts/projects.config.ts.`,
    );
  }

  const id = config.repo.split("/").at(1) ?? config.repo;

  return {
    id,
    name: config.name ?? id,
    summary,
    ...(config.role ? { role: config.role } : {}),
    stack: resolveStack(config, metadata),
    ...(config.concepts ? { concepts: config.concepts } : {}),
    highlights: config.highlights,
    links: resolveLinks(config, metadata),
    featured: config.featured,
  };
}

// Featured projects first, then declaration order. Sorting here (not in the
// tool) keeps the artifact itself the single ranking source.
function orderProjects(
  built: Array<{ project: PortfolioProject; config: ProjectConfig }>,
): PortfolioProject[] {
  return built
    .map((entry, index) => ({ ...entry, index }))
    .sort((left, right) => {
      if (left.config.featured !== right.config.featured) {
        return left.config.featured ? -1 : 1;
      }
      return left.index - right.index;
    })
    .map(({ project }) => project);
}

async function main() {
  const built: Array<{ project: PortfolioProject; config: ProjectConfig }> = [];

  for (const config of configuredProjects) {
    const metadata =
      config.visibility === "public" ? await fetchRepo(config.repo) : undefined;
    built.push({ project: buildProject(config, metadata), config });
  }

  const ordered = orderProjects(built);

  // Zod validates the merged output, not just its inputs: the artifact is a
  // contract between this script and the API, so a bad merge fails here.
  const artifact = portfolioArtifactSchema.parse({ version: 1, projects: ordered });
  const json = `${JSON.stringify(artifact, null, 2)}\n`;

  // The directory is gitignored and may not exist in a fresh checkout, since
  // every file in it is generated.
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, json);
  const digest = createHash("sha256").update(json).digest("hex");

  console.log(`Wrote ${artifact.projects.length} projects to ${outputPath}`);
  console.log(`sha256=${digest}`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
