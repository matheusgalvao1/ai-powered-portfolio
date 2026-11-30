import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type {
  LearningPath,
  PortfolioProject,
  UrgentContactNotifier,
} from "@portfolio/tools";
import { buildSystemPrompt } from "./prompt.js";
import { createPortfolioToolset } from "./tools.js";

const promptPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../prompts/system.md",
);

const CONTACT = { email: "mailto:hello@example.com", linkedin: "", github: "" };
const PROJECT: PortfolioProject = {
  id: "demo",
  name: "Demo",
  summary: "A demo project",
  stack: ["TypeScript"],
  highlights: ["Does something useful"],
  links: {},
  featured: true,
};
const PATH: LearningPath = {
  id: "demo-path",
  title: "Demo Path",
  url: "https://codesignal.com/learn/paths/demo-path",
  level: "intermediate",
  targetJob: "Data Analyst",
  status: "live",
  summary: "A demo path.",
  whatWasBuilt: "Learners build a demo.",
  topics: ["Python"],
  tools: ["Python"],
  courseCount: 0,
  courses: [],
};
const CONTEXT = { sessionId: "test-session", clientKey: "test-client" };
const NOTIFIER: UrgentContactNotifier = { send: async () => true };

type BuildOptions = {
  contact?: boolean;
  projects?: boolean;
  learningPaths?: boolean;
  urgent?: boolean;
};

function build({
  contact = true,
  projects = true,
  learningPaths = true,
  urgent = true,
}: BuildOptions = {}) {
  const toolset = createPortfolioToolset({
    contact: contact ? CONTACT : { email: "", linkedin: "", github: "" },
    projects: projects ? [PROJECT] : undefined,
    learningPaths: learningPaths ? [PATH] : undefined,
    notifier: urgent ? NOTIFIER : undefined,
  });

  return {
    prompt: buildSystemPrompt({
      systemPromptPath: promptPath,
      knowledgeBase: "Knowledge base body",
      toolSections: toolset.promptSections,
    }),
    sectionNames: toolset.promptSections.map((section) => section.name),
    registryNames: toolset.createRegistry(CONTEXT).specs().map((spec) => spec.name),
  };
}

describe("buildSystemPrompt", () => {
  it("inlines the knowledge base and leaves no placeholders behind", () => {
    const { prompt } = build();

    expect(prompt).toContain("Knowledge base body");
    expect(prompt).not.toContain("{{");
  });

  it("renders one H3 section per registered tool, in declared order", () => {
    const { prompt, registryNames } = build();

    expect(registryNames).toEqual([
      "get_contact_information",
      "list_projects",
      "list_learning_paths",
      "get_learning_path_details",
      "ask_user",
      "request_urgent_contact",
    ]);

    // Nothing else may add a tool section by hand: every ### heading is either
    // the shared "General" rules or a tool the registry actually exposes.
    const headings = [...prompt.matchAll(/^### (.+)$/gm)].map((match) => match[1]);
    expect(headings).toEqual(["General", ...registryNames]);
  });

  it("keeps the prompt and the registry in agreement for every combination", () => {
    // This is the invariant the old split between server.ts and agent.ts could
    // not guarantee: the model is never told about a tool it cannot call, and
    // no callable tool is missing its rules.
    const combinations: BuildOptions[] = [
      {},
      { contact: false },
      { projects: false },
      { learningPaths: false },
      { urgent: false },
      { contact: false, projects: false, learningPaths: false, urgent: false },
    ];

    for (const options of combinations) {
      const { sectionNames, registryNames } = build(options);
      expect(sectionNames).toEqual(registryNames);
    }
  });

  it("omits the contact section and tool when nothing is configured", () => {
    const { prompt } = build({ contact: false });

    expect(prompt).not.toContain("### get_contact_information");
    expect(prompt).not.toContain("get_contact_information");
  });

  it("omits the projects section when the artifact is unavailable", () => {
    // Pointing the model at a tool the registry does not expose would make it
    // call into a guaranteed error.
    const { prompt } = build({ projects: false });

    expect(prompt).not.toContain("### list_projects");
    expect(prompt).not.toContain("list_projects");
  });

  it("omits the learning-path sections when the catalogue is unavailable", () => {
    const { prompt } = build({ learningPaths: false });

    expect(prompt).not.toContain("### list_learning_paths");
    expect(prompt).not.toContain("list_learning_paths");
    expect(prompt).not.toContain("get_learning_path_details");
  });

  it("frames learning paths as authored curriculum, without outcomes", () => {
    const { prompt } = build();

    expect(prompt).toContain("not as client projects");
    expect(prompt).toContain("never claim learner outcomes");
  });

  it("omits the urgent-contact section when Telegram is not configured", () => {
    const { prompt } = build({ urgent: false });

    expect(prompt).not.toContain("### request_urgent_contact");
    expect(prompt).not.toContain("request_urgent_contact");
  });

  it("keeps ask_user and only mentions the urgent confirmation when available", () => {
    expect(build({ urgent: true }).prompt).toContain(
      "urgent-contact confirmation below",
    );
    const withoutUrgent = build({ urgent: false }).prompt;
    expect(withoutUrgent).toContain("### ask_user");
    expect(withoutUrgent).not.toContain("urgent-contact confirmation");
  });

  it("adapts the urgent-contact fallback to whether contact details exist", () => {
    expect(build({ contact: true, urgent: true }).prompt).toContain(
      "point them to Matheus's public contact details",
    );
    const withoutContact = build({ contact: false, urgent: true }).prompt;
    expect(withoutContact).toContain("cannot share another way to reach him");
    expect(withoutContact).not.toContain("get_contact_information");
  });
});
