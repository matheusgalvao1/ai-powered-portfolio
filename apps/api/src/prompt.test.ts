import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "./prompt.js";

const promptPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../prompts/system.md",
);

function build(includesProjects: boolean): string {
  return buildSystemPrompt({
    systemPromptPath: promptPath,
    knowledgeBase: "Knowledge base body",
    includesProjects,
  });
}

describe("buildSystemPrompt", () => {
  it("inlines the knowledge base and leaves no placeholders behind", () => {
    const prompt = build(true);

    expect(prompt).toContain("Knowledge base body");
    expect(prompt).not.toContain("{{");
  });

  it("documents list_projects when the tool is registered", () => {
    expect(build(true)).toContain("- Use list_projects");
  });

  it("omits the projects rule when the artifact is unavailable", () => {
    // Pointing the model at a tool the registry does not expose would make it
    // call into a guaranteed error.
    expect(build(false)).not.toContain("list_projects");
  });
});
