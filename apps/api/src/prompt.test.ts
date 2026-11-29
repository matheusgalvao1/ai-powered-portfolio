import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "./prompt.js";

const promptPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../prompts/system.md",
);

function build({
  contact = true,
  projects = true,
  urgent = true,
}: {
  contact?: boolean;
  projects?: boolean;
  urgent?: boolean;
} = {}): string {
  return buildSystemPrompt({
    systemPromptPath: promptPath,
    knowledgeBase: "Knowledge base body",
    includesContact: contact,
    includesProjects: projects,
    includesUrgentContact: urgent,
  });
}

describe("buildSystemPrompt", () => {
  it("inlines the knowledge base and leaves no placeholders behind", () => {
    const prompt = build();

    expect(prompt).toContain("Knowledge base body");
    expect(prompt).not.toContain("{{");
  });

  it("documents get_contact_information only when contact details are configured", () => {
    expect(build({ contact: true })).toContain("- Use get_contact_information");
    expect(build({ contact: false })).not.toContain("get_contact_information");
  });

  it("documents list_projects only when the artifact is available", () => {
    expect(build({ projects: true })).toContain("- Use list_projects");
    // Pointing the model at a tool the registry does not expose would make it
    // call into a guaranteed error.
    expect(build({ projects: false })).not.toContain("list_projects");
  });

  it("documents urgent contact only when Telegram is configured", () => {
    expect(build({ urgent: true })).toContain("request_urgent_contact");
    expect(build({ urgent: false })).not.toContain("request_urgent_contact");
  });

  it("mentions the urgent-contact confirmation in the ask_user rule only when available", () => {
    expect(build({ urgent: true })).toContain("urgent-contact confirmation below");
    expect(build({ urgent: false })).not.toContain("urgent-contact confirmation");
  });

  it("adapts the urgent-contact fallback to whether contact details exist", () => {
    expect(build({ contact: true, urgent: true })).toContain(
      "point them to Matheus's public contact details",
    );
    const withoutContact = build({ contact: false, urgent: true });
    expect(withoutContact).toContain("cannot share another way to reach him");
    expect(withoutContact).not.toContain("get_contact_information");
  });
});
