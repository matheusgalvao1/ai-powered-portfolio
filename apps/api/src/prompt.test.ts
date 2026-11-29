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
  learningPaths = true,
  urgent = true,
}: {
  contact?: boolean;
  projects?: boolean;
  learningPaths?: boolean;
  urgent?: boolean;
} = {}): string {
  return buildSystemPrompt({
    systemPromptPath: promptPath,
    knowledgeBase: "Knowledge base body",
    includesContact: contact,
    includesProjects: projects,
    includesLearningPaths: learningPaths,
    includesUrgentContact: urgent,
  });
}

describe("buildSystemPrompt", () => {
  it("inlines the knowledge base and leaves no placeholders behind", () => {
    const prompt = build();

    expect(prompt).toContain("Knowledge base body");
    expect(prompt).not.toContain("{{");
  });

  it("gives each available tool its own H3 section", () => {
    const prompt = build();

    expect(prompt).toContain("### get_contact_information");
    expect(prompt).toContain("### list_projects");
    expect(prompt).toContain("### list_learning_paths");
    expect(prompt).toContain("### get_learning_path_details");
    expect(prompt).toContain("### ask_user");
    expect(prompt).toContain("### request_urgent_contact");
  });

  it("omits the contact section and tool when nothing is configured", () => {
    const prompt = build({ contact: false });

    expect(prompt).not.toContain("### get_contact_information");
    expect(prompt).not.toContain("get_contact_information");
  });

  it("omits the projects section when the artifact is unavailable", () => {
    // Pointing the model at a tool the registry does not expose would make it
    // call into a guaranteed error.
    const prompt = build({ projects: false });

    expect(prompt).not.toContain("### list_projects");
    expect(prompt).not.toContain("list_projects");
  });

  it("omits the learning-path sections when the catalogue is unavailable", () => {
    const prompt = build({ learningPaths: false });

    expect(prompt).not.toContain("### list_learning_paths");
    expect(prompt).not.toContain("list_learning_paths");
    expect(prompt).not.toContain("get_learning_path_details");
  });

  it("frames learning paths as authored curriculum, without outcomes", () => {
    const prompt = build();

    expect(prompt).toContain("not as client projects");
    expect(prompt).toContain("never claim learner outcomes");
  });

  it("omits the urgent-contact section when Telegram is not configured", () => {
    const prompt = build({ urgent: false });

    expect(prompt).not.toContain("### request_urgent_contact");
    expect(prompt).not.toContain("request_urgent_contact");
  });

  it("keeps ask_user and only mentions the urgent confirmation when available", () => {
    expect(build({ urgent: true })).toContain("urgent-contact confirmation below");
    const withoutUrgent = build({ urgent: false });
    expect(withoutUrgent).toContain("### ask_user");
    expect(withoutUrgent).not.toContain("urgent-contact confirmation");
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
