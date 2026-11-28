import { readFileSync } from "node:fs";

// Kept here rather than in the template so the prompt never points the model
// at a tool the registry does not expose (the artifact may be absent locally).
const PROJECTS_GUIDANCE =
  "- Use list_projects when someone asks what Matheus has built, wants examples " +
  "of his work, or asks whether he has experience with a specific technology; " +
  "pass `skill` for that technology. If it returns no match, say you do not " +
  "have a project that matches instead of guessing. Do not list every project " +
  "unprompted.\n";

export function buildSystemPrompt({
  systemPromptPath,
  knowledgeBase,
  includesProjects,
}: {
  systemPromptPath: string;
  knowledgeBase: string;
  includesProjects: boolean;
}): string {
  const template = readFileSync(systemPromptPath, "utf8");
  const withTools = template.replace(
    "{{PROJECTS_GUIDANCE}}\n",
    includesProjects ? PROJECTS_GUIDANCE : "",
  );

  return withTools.replace("{{KNOWLEDGE_BASE}}", () => knowledgeBase.trim());
}
