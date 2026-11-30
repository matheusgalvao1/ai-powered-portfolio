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
    "- Use get_contact_information when someone asks how to reach Matheus. " +
    "Answer background, experience, and skills questions from the knowledge base.\n\n",
  order: 10,
  inputSchema: z.object({}),
};

// The contact links come from the public profile in @portfolio/shared, not from
// the knowledge base — they are identity data the sidebar renders too.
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
