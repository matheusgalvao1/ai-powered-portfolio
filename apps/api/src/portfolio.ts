import { readFileSync } from "node:fs";
import { parsePortfolioArtifact, type PortfolioProject } from "@portfolio/tools";

// The artifact is generated, not committed (see scripts/sync-github.ts), so a
// fresh checkout or a dev who has only synced Notion will not have it. Missing
// or malformed data disables the tool instead of failing startup: the rest of
// the assistant still answers, and the reason shows up in the logs.
export function loadPortfolioProjects(
  path: string,
): PortfolioProject[] | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      console.warn(
        `No portfolio artifact at ${path}; the list_projects tool is unavailable. Run \`pnpm sync:github\` to generate it.`,
      );
      return undefined;
    }
    throw error;
  }

  try {
    const projects = parsePortfolioArtifact(raw);
    if (projects.length === 0) {
      console.warn(
        `${path} contains no projects; the list_projects tool is unavailable.`,
      );
      return undefined;
    }
    return projects;
  } catch (error) {
    console.error(
      `Ignoring invalid portfolio artifact at ${path}; the list_projects tool is unavailable.`,
      error,
    );
    return undefined;
  }
}
