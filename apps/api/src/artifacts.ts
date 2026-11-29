import { readFileSync } from "node:fs";

// Every corpus-backed tool follows the same rule: a missing or malformed file
// disables the tools that depend on it instead of failing startup. The rest of
// the assistant still answers, and the reason shows up in the logs.
export function loadArtifact<T>({
  path,
  parse,
  label,
  hint,
}: {
  path: string;
  parse: (raw: string) => T;
  label: string;
  hint?: string;
}): T | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      console.warn(
        `No ${label} at ${path}; its tools are unavailable.${hint ? ` ${hint}` : ""}`,
      );
      return undefined;
    }
    throw error;
  }

  try {
    return parse(raw);
  } catch (error) {
    console.error(
      `Ignoring invalid ${label} at ${path}; its tools are unavailable.`,
      error,
    );
    return undefined;
  }
}
