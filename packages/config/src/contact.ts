// Public contact links, rendered by the web sidebar and served to the agent's
// get_contact_information tool. Unset values simply don't render — the sidebar
// hides the button, the API returns 404, and the tool is left out of the
// registry. Use full schemes: `mailto:` for email, `https://` for the rest.
export type ContactLinks = {
  email: string;
  linkedin: string;
  github: string;
};

export const contactConfig: ContactLinks = {
  email: process.env.CONTACT_EMAIL ?? "",
  linkedin: process.env.CONTACT_LINKEDIN ?? "",
  github: process.env.CONTACT_GITHUB ?? "",
};

export function hasContactInformation(contact: ContactLinks): boolean {
  return Object.values(contact).some((value) => value.trim().length > 0);
}
