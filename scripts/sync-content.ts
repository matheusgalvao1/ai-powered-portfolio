import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { contentArtifactSchema } from "@portfolio/tools";
import { documentsFromSources } from "./contentSources.js";

// The private content checkout is the only source of the knowledge base and
// the long-tail corpus. Everything is read here, at build time, and written to
// gitignored paths the API loads at startup. The running API never contacts
// GitHub.
const repoRootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = process.env.CONTENT_SOURCE;

if (!sourceDir) {
  console.error(
    "Missing CONTENT_SOURCE. Point it at a checkout of matheusgalvao1/portfolio-content " +
      "(the directory containing knowledge.md), then run pnpm sync:content again.",
  );
  process.exit(1);
}

const sourceRoot = resolve(sourceDir);

function readOptional(path: string, label: string): string | undefined {
  if (!existsSync(path)) {
    console.warn(`No ${label} at ${path}; skipping it.`);
    return undefined;
  }
  return readFileSync(path, "utf8");
}

function readMarkdown(
  directory: string,
): Array<{ path: string; raw: string }> {
  if (!existsSync(directory)) {
    return [];
  }

  const files: Array<{ path: string; raw: string }> = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
        continue;
      }
      if (
        !entry.isFile() ||
        !entry.name.toLowerCase().endsWith(".md") ||
        entry.name.toLowerCase() === "readme.md"
      ) {
        continue;
      }
      files.push({
        path: relative(repoRootDir, fullPath),
        raw: readFileSync(fullPath, "utf8"),
      });
    }
  };

  visit(directory);
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

const knowledgePath = join(sourceRoot, "knowledge.md");
let knowledgeRaw: string;
try {
  knowledgeRaw = readFileSync(knowledgePath, "utf8");
} catch {
  console.error(`Could not read ${knowledgePath}. Check CONTENT_SOURCE and the checkout.`);
  process.exit(1);
}

const knowledge = `${knowledgeRaw.trim()}\n`;
if (knowledge.trim().length === 0) {
  console.error(`${knowledgePath} is empty; refusing to overwrite the knowledge base.`);
  process.exit(1);
}

const artifact = contentArtifactSchema.parse(
  documentsFromSources({
    learningPathsRaw: readOptional(
      join(sourceRoot, "learning-paths.json"),
      "learning-path catalogue",
    ),
    portfolioRaw: readOptional(
      join(repoRootDir, "knowledge/portfolio.json"),
      "project artifact (run pnpm sync:github first)",
    ),
    markdown: readMarkdown(join(sourceRoot, "content")),
  }),
);

const content = `${JSON.stringify(artifact)}\n`;
const digest = createHash("sha256")
  .update(knowledge)
  .update(content)
  .digest("hex");

// The directory is gitignored and may not exist in a fresh checkout, since
// every file in it is generated.
const knowledgeDir = join(repoRootDir, "knowledge");
mkdirSync(knowledgeDir, { recursive: true });
writeFileSync(join(knowledgeDir, "knowledge-base.md"), knowledge);
writeFileSync(join(knowledgeDir, "content.json"), content);
writeFileSync(join(knowledgeDir, "content.sha"), `${digest}\n`);

const collections = new Map<string, number>();
for (const document of artifact.documents) {
  collections.set(
    document.collection,
    (collections.get(document.collection) ?? 0) + 1,
  );
}

console.log(
  [
    `Synced content from ${sourceRoot}.`,
    `Documents: ${artifact.documents.length} (${[...collections.entries()]
      .map(([collection, count]) => `${collection} ${count}`)
      .join(", ") || "none"}).`,
    `Knowledge base: ${Buffer.byteLength(knowledge)} bytes.`,
    `sha256:${digest}`,
  ].join(" "),
);
