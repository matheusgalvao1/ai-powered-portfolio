import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { profile } from "@portfolio/shared";
import type { ContentDocument, OwnerNotifier } from "@portfolio/tools";
import { buildProfileSection, buildSystemPrompt } from "./prompt.js";
import { createPortfolioToolset } from "./tools.js";

const promptPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../prompts/system.md",
);

const DOCUMENTS: ContentDocument[] = [
  {
    id: "projects/demo",
    collection: "projects",
    title: "Demo",
    summary: "A demo project",
    tags: ["TypeScript"],
    aliases: [],
    sections: [
      { id: "overview", heading: "Overview", text: "A demo project." },
      { id: "highlights", heading: "Highlights", text: "Does something useful." },
    ],
  },
];
const CONTEXT = { sessionId: "test-session", clientKey: "test-client" };
const NOTIFIER: OwnerNotifier = { send: async () => true };

type BuildOptions = {
  content?: boolean;
  notifications?: boolean;
};

function build({ content = true, notifications = true }: BuildOptions = {}) {
  const toolset = createPortfolioToolset({
    content: content ? DOCUMENTS : undefined,
    notifier: notifications ? NOTIFIER : undefined,
  });

  return {
    prompt: buildSystemPrompt({
      systemPromptPath: promptPath,
      knowledgeBase: "Knowledge base body",
      profileSection: buildProfileSection(profile),
      toolSections: toolset.promptSections,
    }),
    sectionNames: toolset.promptSections.map((section) => section.name),
    registryNames: toolset.createRegistry(CONTEXT).specs().map((spec) => spec.name),
  };
}

describe("buildSystemPrompt", () => {
  it("inlines the profile, the knowledge base, and no placeholders", () => {
    const { prompt } = build();

    expect(prompt).toContain(profile.name);
    expect(prompt).toContain(profile.contact.email);
    expect(prompt).toContain("Knowledge base body");
    expect(prompt).not.toContain("{{");
  });

  it("renders one H3 section per registered tool, in declared order", () => {
    const { prompt, registryNames } = build();

    expect(registryNames).toEqual([
      "search_content",
      "read_content",
      "ask_user",
      "notify_owner",
    ]);

    // Nothing else may add a tool section by hand: every ### heading is either
    // the shared "General" rules or a tool the registry actually exposes.
    const headings = [...prompt.matchAll(/^### (.+)$/gm)].map((match) => match[1]);
    expect(headings).toEqual(["General", ...registryNames]);
  });

  it("keeps the prompt and the registry in agreement for every combination", () => {
    const combinations: BuildOptions[] = [
      {},
      { content: false },
      { notifications: false },
      { content: false, notifications: false },
    ];

    for (const options of combinations) {
      const { sectionNames, registryNames } = build(options);
      expect(sectionNames).toEqual(registryNames);
    }
  });

  it("omits the content tools when the corpus is unavailable", () => {
    const { prompt } = build({ content: false });

    expect(prompt).not.toContain("### search_content");
    expect(prompt).not.toContain("### read_content");
    expect(prompt).not.toContain("search_content");
    expect(prompt).not.toContain("read_content");
  });

  it("omits notify_owner when the channel is not configured", () => {
    const { prompt } = build({ notifications: false });

    expect(prompt).not.toContain("### notify_owner");
    expect(prompt).not.toContain("notify_owner");
  });

  it("keeps ask_user and only mentions the notification confirmation when available", () => {
    expect(build({ notifications: true }).prompt).toContain(
      "notification confirmation below",
    );
    const withoutNotifications = build({ notifications: false }).prompt;
    expect(withoutNotifications).toContain("### ask_user");
    expect(withoutNotifications).not.toContain("notification confirmation");
  });

  it("states that there are no contact links when none are configured", () => {
    const section = buildProfileSection({
      ...profile,
      contact: { email: "", linkedin: "", github: "" },
    });

    expect(section).toContain("No public contact links are configured");
  });
});
