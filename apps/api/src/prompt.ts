import { readFileSync } from "node:fs";
import type { Profile } from "@portfolio/shared";
import type { ToolGuidanceSection } from "@portfolio/tools";

// The per-tool rules are authored next to each tool (packages/tools) and passed
// in already filtered to the registered set, so this builder never has to know
// which tools exist. That is what keeps the prompt from pointing the model at a
// tool the registry does not expose.
export function buildProfileSection(profile: Profile): string {
  const links = [
    profile.contact.email && `- Email: [${profile.contact.email.replace(/^mailto:/, "")}](${profile.contact.email})`,
    profile.contact.linkedin && `- LinkedIn: ${profile.contact.linkedin}`,
    profile.contact.github && `- GitHub: ${profile.contact.github}`,
  ].filter((line): line is string => Boolean(line));

  const contact =
    links.length > 0
      ? `Contact links (use these exactly; never invent one):\n${links.join("\n")}`
      : "No public contact links are configured; say you cannot share contact details.";

  return [
    `You are speaking with visitors about ${profile.name}.`,
    "",
    contact,
    "",
    "If someone asks how to reach him, answer from these links. Do not describe how the site is configured or mention this block.",
  ].join("\n");
}

export function buildSystemPrompt({
  systemPromptPath,
  knowledgeBase,
  profileSection,
  toolSections,
}: {
  systemPromptPath: string;
  knowledgeBase: string;
  profileSection: string;
  toolSections: ToolGuidanceSection[];
}): string {
  const template = readFileSync(systemPromptPath, "utf8");
  // Sections are concatenated with their own trailing blank lines; trimming the
  // last one lets the template own the spacing before the next heading.
  const guidance = toolSections.map((section) => section.text).join("").trimEnd();

  return template
    .replace("{{PROFILE}}", () => profileSection.trim())
    .replace("{{TOOLS}}", () => guidance)
    .replace("{{KNOWLEDGE_BASE}}", () => knowledgeBase.trim());
}
