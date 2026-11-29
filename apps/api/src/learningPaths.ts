import { parseLearningPaths, type LearningPath } from "@portfolio/tools";
import { loadArtifact } from "./artifacts.js";

// The catalogue is committed (content/learning-paths.json), so a missing file
// means a broken image rather than an empty machine. Degrade like the other
// corpora instead of refusing to start.
export function loadLearningPaths(
  path: string,
): LearningPath[] | undefined {
  const paths = loadArtifact({
    path,
    parse: parseLearningPaths,
    label: "learning-path catalogue",
  });

  if (paths && paths.length === 0) {
    console.warn(
      `${path} contains no learning paths; the learning-path tools are unavailable.`,
    );
    return undefined;
  }

  return paths;
}
