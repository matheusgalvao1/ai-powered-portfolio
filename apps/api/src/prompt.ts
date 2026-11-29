import { readFileSync } from "node:fs";

// Guidance stays here rather than in the template so the prompt never points
// the model at a tool the registry does not expose. Contact, projects,
// learning paths, and urgent contact all depend on deploy-time data.
const CONTACT_SECTION =
  "### get_contact_information\n\n" +
  "- Use get_contact_information when someone asks how to reach Matheus. " +
  "Answer background, experience, and skills questions from the knowledge base.\n\n";

const PROJECTS_SECTION =
  "### list_projects\n\n" +
  "- Use list_projects when someone asks what Matheus has built, wants examples " +
  "of his work, or asks whether he has experience with a specific technology; " +
  "pass `skill` for that technology. If it returns no match, say you do not " +
  "have a project that matches instead of guessing. Do not list every project " +
  "unprompted.\n\n";

const LEARNING_PATHS_SECTION =
  "### list_learning_paths\n\n" +
  "- Use list_learning_paths when someone asks what Matheus has taught, what " +
  "curriculum he designed, or whether a topic appears in his teaching. Learning " +
  "paths are CodeSignal curriculum he authored: describe them as teaching " +
  "material he designed and wrote, not as client projects, and never claim " +
  "learner outcomes, completion numbers, or ratings. Do not enumerate paths " +
  "unless the question needs it.\n\n" +
  "### get_learning_path_details\n\n" +
  "- Use get_learning_path_details with an id from list_learning_paths to read " +
  "one path in full, including its courses. Do not read paths the visitor did " +
  "not ask about.\n\n";

function askUserSection(includesUrgentContact: boolean): string {
  return (
    "### ask_user\n\n" +
    "- Use ask_user to ask a question with two to four short options when the " +
    "visitor's request is genuinely ambiguous, for example which project, role, " +
    "or time period they mean" +
    (includesUrgentContact
      ? "; the only other allowed use is the urgent-contact confirmation below"
      : "") +
    ". Ask one question; do not use it for small talk or anything the knowledge " +
    "base already answers. Calling it ends your turn, and the visitor's choice " +
    "arrives as their next message.\n\n"
  );
}

function urgentContactSection({
  includesContact,
}: {
  includesContact: boolean;
}): string {
  const fallback = includesContact
    ? "point them to Matheus's public contact details"
    : "say you cannot share another way to reach him";

  return (
    "### request_urgent_contact\n\n" +
    [
      "- When a visitor asks to reach Matheus urgently, first decide whether their message already contains a note worth sending: something specific Matheus could act on, such as who they are, the role or topic, and what they want. If it only says they need to reach him, ask one short plain-text question for the missing detail — \"What would you like me to pass along to Matheus?\" — and end your turn. Do not use ask_user for an open-ended message; it is for choosing between options. If their message is already a clear note, do not ask for it again.",
      "- Once the note is clear, use ask_user to confirm before notifying: ask \"Ready for me to pass your note along to Matheus?\" with options \"Yes, pass it along\" and \"No, not now\". Only after an explicit yes in the visitor's latest message, call request_urgent_contact with the note in the visitor's own words — no greeting or commentary from you, no details they did not say. If they have already explicitly confirmed, call it directly. Never call it because you judged a message urgent, and do not call it more than once for the same note.",
      "- After a notification attempt, report the result precisely:",
      "  - `notified: true`: say the note was passed along.",
      "  - `reason: \"chat_limit\"`: this conversation has reached its limit for notes; do not offer to send more.",
      "  - `reason: \"chat_rate_limited\"`: too many notes in a short time; ask them to try again in a few minutes. Treat `retryAfterSeconds` as a rough guide; never promise an exact time or mention a limit, window, or channel.",
      `  - \`reason: "ip_limit"\`: this network has reached its limit for notes; ${fallback}.`,
      `  - \`reason: "failed"\`: say it could not be sent; ${fallback}.`,
      "  Never describe, guess, or repeat how Matheus is contacted, where the note is delivered, or any delivery details.",
      "",
    ].join("\n") +
    "\n"
  );
}

export function buildSystemPrompt({
  systemPromptPath,
  knowledgeBase,
  includesContact,
  includesProjects,
  includesLearningPaths,
  includesUrgentContact,
}: {
  systemPromptPath: string;
  knowledgeBase: string;
  includesContact: boolean;
  includesProjects: boolean;
  includesLearningPaths: boolean;
  includesUrgentContact: boolean;
}): string {
  const template = readFileSync(systemPromptPath, "utf8");
  const withTools = template
    .replace("{{CONTACT_SECTION}}\n", includesContact ? CONTACT_SECTION : "")
    .replace("{{PROJECTS_SECTION}}\n", includesProjects ? PROJECTS_SECTION : "")
    .replace(
      "{{LEARNING_PATHS_SECTION}}\n",
      includesLearningPaths ? LEARNING_PATHS_SECTION : "",
    )
    .replace("{{ASK_USER_SECTION}}\n", askUserSection(includesUrgentContact))
    .replace(
      "{{URGENT_CONTACT_SECTION}}\n",
      includesUrgentContact ? urgentContactSection({ includesContact }) : "",
    );

  return withTools.replace("{{KNOWLEDGE_BASE}}", () => knowledgeBase.trim());
}
