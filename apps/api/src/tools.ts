import { hasContactInformation, type ContactLinks } from "@portfolio/config";
import {
  createAskUserModule,
  createContactModule,
  createGetLearningPathDetailsModule,
  createListLearningPathsModule,
  createProjectsModule,
  createToolRegistryFromModules,
  createUrgentContactModule,
  createUrgentContactState,
  guidanceSections,
  type LearningPath,
  type PortfolioProject,
  type ToolContext,
  type ToolGuidanceSection,
  type ToolModule,
  type ToolRegistry,
  type UrgentContactNotifier,
} from "@portfolio/tools";

// The one place this deployment decides which tools exist. The prompt's tool
// sections and the callable registry are both built from this list, so they
// cannot disagree: a tool is either advertised and callable, or absent from
// both. Add a tool by importing its module and pushing it here.
export type PortfolioToolset = {
  // Rendered under "## Tools" in the system prompt, in the order each tool
  // declares.
  promptSections: ToolGuidanceSection[];
  // A fresh registry per turn so turn-scoped tools (urgent contact) capture the
  // right conversation without sharing mutable state across requests.
  createRegistry(context: ToolContext): ToolRegistry;
};

export function createPortfolioToolset({
  contact,
  projects,
  learningPaths,
  notifier,
}: {
  contact: ContactLinks;
  projects?: PortfolioProject[] | undefined;
  learningPaths?: LearningPath[] | undefined;
  notifier?: UrgentContactNotifier | undefined;
}): PortfolioToolset {
  const modules: ToolModule[] = [];

  if (hasContactInformation(contact)) {
    modules.push(createContactModule(contact));
  }
  if (projects) {
    modules.push(createProjectsModule(projects));
  }
  if (learningPaths) {
    modules.push(createListLearningPathsModule(learningPaths));
    modules.push(createGetLearningPathDetailsModule(learningPaths));
  }
  modules.push(createAskUserModule());
  if (notifier) {
    modules.push(
      createUrgentContactModule({
        notifier,
        // Shared across turns so the conversation and client limits hold for
        // the whole process, like the other in-memory limiters.
        state: createUrgentContactState(),
      }),
    );
  }

  return {
    promptSections: guidanceSections(modules),
    createRegistry: (context) => createToolRegistryFromModules(modules, context),
  };
}
