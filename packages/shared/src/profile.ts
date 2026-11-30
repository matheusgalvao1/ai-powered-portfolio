// Public identity and contact links for the site and the assistant. These are
// deliberately committed: the sidebar already renders them, and the assistant
// is expected to repeat them. Anything that must not be spoken to a visitor
// belongs in the private content checkout instead.
export type ContactLinks = {
  email: string;
  linkedin: string;
  github: string;
};

export type Profile = {
  name: string;
  contact: ContactLinks;
};

export const profile: Profile = {
  name: "Matheus Galvao",
  contact: {
    email: "mailto:matheusgalvao@protonmail.com",
    linkedin: "https://www.linkedin.com/in/matheus-rigoni-galvao",
    github: "https://github.com/matheusgalvao1",
  },
};

export function hasContactInformation(contact: ContactLinks): boolean {
  return Object.values(contact).some((value) => value.trim().length > 0);
}
