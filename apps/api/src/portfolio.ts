import { parsePortfolioArtifact, type PortfolioProject } from "@portfolio/tools";
import { loadArtifact } from "./artifacts.js";

// The artifact is generated, not committed (see scripts/sync-github.ts), so a
// fresh checkout or a dev who has only synced Notion will not have it.
export function loadPortfolioProjects(
  path: string,
): PortfolioProject[] | undefined {
  const projects = loadArtifact({
    path,
    parse: parsePortfolioArtifact,
    label: "portfolio artifact",
    hint: "Run `pnpm sync:github` to generate it.",
  });

  if (projects && projects.length === 0) {
    console.warn(
      `${path} contains no projects; the list_projects tool is unavailable.`,
    );
    return undefined;
  }

  return projects;
}
