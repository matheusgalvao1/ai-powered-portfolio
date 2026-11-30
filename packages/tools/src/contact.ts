import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolModule } from "./types.js";

export type ContactLinks = {
  email: string;
  linkedin: string;
  github: string;
};

const definition: ToolDefinition = {
  name: "get_contact_information",
  description:
    "Return the owner's public contact information (email, LinkedIn, GitHub).",
  uiLabel: "Looking up contact info",
  guidance:
    "### get_contact_information\n\n" +
    "- Use get_contact_information when someone asks how to reach Matheus. " +
    "Answer background, experience, and skills questions from the knowledge base.\n\n",
  order: 10,
  inputSchema: z.object({}),
};

// The contact links come from packages/config (CONTACT_* env vars), not from
// the portfolio data file — they are deploy-level config, not knowledge-base
// content.
export function createContactModule(contact: ContactLinks): ToolModule {
  return {
    definition,
    create: (_context: ToolContext) => ({
      ...definition,
      execute: () => {
        const configured = Object.values(contact).some(
          (value) => value.trim().length > 0,
        );
        if (!configured) {
          return {
            ok: false,
            error: "No contact information is currently configured.",
          };
        }
        return contact;
      },
    }),
  };
}
