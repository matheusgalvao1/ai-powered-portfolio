import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The private content checkout is the only source of the knowledge base. It is
// read here, at build time, and written to the gitignored path the API already
// loads at startup. The running API never contacts GitHub.
const repoRootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = process.env.CONTENT_SOURCE;

if (!sourceDir) {
  console.error(
    "Missing CONTENT_SOURCE. Point it at a checkout of matheusgalvao1/portfolio-content " +
      "(the directory containing knowledge.md), then run pnpm sync:content again.",
  );
  process.exit(1);
}

const sourcePath = resolve(sourceDir, "knowledge.md");
const outputPath = join(repoRootDir, "knowledge/knowledge-base.md");
const shaPath = join(repoRootDir, "knowledge/content.sha");

let raw: string;
try {
  raw = readFileSync(sourcePath, "utf8");
} catch {
  console.error(`Could not read ${sourcePath}. Check CONTENT_SOURCE and the checkout.`);
  process.exit(1);
}

const content = raw.trim();
if (content.length === 0) {
  console.error(`${sourcePath} is empty; refusing to overwrite the knowledge base.`);
  process.exit(1);
}

const digest = createHash("sha256").update(content).digest("hex");

writeFileSync(outputPath, `${content}\n`);
writeFileSync(shaPath, `${digest.slice(0, 12)}\n`);

console.log(
  `Synced knowledge base from ${sourcePath} (${Buffer.byteLength(content)} bytes, sha256:${digest.slice(0, 12)}).`,
);
