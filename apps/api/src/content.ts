import { readFileSync } from "node:fs";
import { parseContentArtifact, type ContentDocument } from "@portfolio/tools";

// The corpus is generated, not committed (see scripts/sync-content.ts), so a
// fresh checkout without the private content repo will not have it. Missing or
// malformed data disables the content tools instead of failing startup: the
// rest of the assistant still answers, and the reason shows up in the logs.
export function loadContent(path: string): ContentDocument[] | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      console.warn(
        `No content corpus at ${path}; search_content and read_content are unavailable. Run \`pnpm sync:content\` to generate it.`,
      );
      return undefined;
    }
    throw error;
  }

  try {
    const documents = parseContentArtifact(raw);
    if (documents.length === 0) {
      console.warn(
        `${path} contains no documents; search_content and read_content are unavailable.`,
      );
      return undefined;
    }
    return documents;
  } catch (error) {
    console.error(
      `Ignoring invalid content corpus at ${path}; search_content and read_content are unavailable.`,
      error,
    );
    return undefined;
  }
}
