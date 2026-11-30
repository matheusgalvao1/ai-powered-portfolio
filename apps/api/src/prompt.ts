import { readFileSync } from "node:fs";
import type { ToolGuidanceSection } from "@portfolio/tools";

// The per-tool rules are authored next to each tool (packages/tools) and passed
// in already filtered to the registered set, so this builder never has to know
// which tools exist. That is what keeps the prompt from pointing the model at a
// tool the registry does not expose.
export function buildSystemPrompt({
  systemPromptPath,
  knowledgeBase,
  toolSections,
}: {
  systemPromptPath: string;
  knowledgeBase: string;
  toolSections: ToolGuidanceSection[];
}): string {
  const template = readFileSync(systemPromptPath, "utf8");
  // Sections are concatenated with their own trailing blank lines; trimming the
  // last one lets the template own the spacing before the next heading.
  const guidance = toolSections.map((section) => section.text).join("").trimEnd();

  return template
    .replace("{{TOOLS}}", guidance)
    .replace("{{KNOWLEDGE_BASE}}", () => knowledgeBase.trim());
}
