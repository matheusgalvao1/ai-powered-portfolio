import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLearningPaths } from "@portfolio/tools";

// Copies the catalogue out of the private portfolio-content checkout into
// knowledge/, where the API reads it at startup. The public repo never holds
// the content: the file is gitignored and only exists on a machine or in a CI
// job that checked the private repo out with the read-only deploy key.
const repoRootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = join(repoRootDir, "knowledge/learning-paths.json");

const source = process.env.LEARNING_PATHS_SOURCE?.trim();
if (!source) {
  console.error(
    "Set LEARNING_PATHS_SOURCE to learning-paths.json in a portfolio-content checkout:\n" +
      "  LEARNING_PATHS_SOURCE=../portfolio-content/learning-paths.json pnpm sync:learning-paths",
  );
  process.exit(1);
}

const sourcePath = resolve(source);
let raw: string;
try {
  raw = readFileSync(sourcePath, "utf8");
} catch {
  console.error(`Could not read ${sourcePath}.`);
  process.exit(1);
}

// Validate before writing. The artifact is a contract with the tools, so a bad
// export should fail the deploy here rather than silently disable them later.
const paths = parseLearningPaths(raw);
const content = raw.endsWith("\n") ? raw : `${raw}\n`;

writeFileSync(outputPath, content);
const courses = paths.reduce((total, path) => total + path.courseCount, 0);
const digest = createHash("sha256").update(content).digest("hex");

console.log(
  `Wrote ${paths.length} learning paths (${courses} courses) to ${outputPath}`,
);
console.log(`sha256=${digest}`);
