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
  const guidance = toolSections.map((section) => section.text).join("");

  return template
    .replace("{{TOOLS}}\n", guidance)
    .replace("{{KNOWLEDGE_BASE}}", () => knowledgeBase.trim());
}
