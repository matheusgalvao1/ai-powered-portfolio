import {
  createAskUserModule,
  createContentIndex,
  createNotifyOwnerModule,
  createNotifyOwnerState,
  createReadContentModule,
  createSearchContentModule,
  createToolRegistryFromModules,
  guidanceSections,
  type ContentDocument,
  type OwnerNotifier,
  type ToolContext,
  type ToolGuidanceSection,
  type ToolModule,
  type ToolRegistry,
} from "@portfolio/tools";

// The one place this deployment decides which tools exist. The prompt's tool
// sections and the callable registry are both built from this list, so they
// cannot disagree: a tool is either advertised and callable, or absent from
// both. Add a tool by importing its module and pushing it here.
export type PortfolioToolset = {
  // Rendered under "## Tools" in the system prompt, in the order each tool
  // declares.
  promptSections: ToolGuidanceSection[];
  // A fresh registry per turn so turn-scoped tools (owner notifications)
  // capture the right conversation without sharing mutable state across
  // requests.
  createRegistry(context: ToolContext): ToolRegistry;
};

export function createPortfolioToolset({
  content,
  notifier,
}: {
  content?: ContentDocument[] | undefined;
  notifier?: OwnerNotifier | undefined;
}): PortfolioToolset {
  const modules: ToolModule[] = [];

  if (content && content.length > 0) {
    // Built once and shared by both tools; the index is read-only after boot.
    const index = createContentIndex(content);
    modules.push(createSearchContentModule(index));
    modules.push(createReadContentModule(index));
  }

  modules.push(createAskUserModule());

  if (notifier) {
    modules.push(
      createNotifyOwnerModule({
        notifier,
        // Shared across turns so the conversation and client limits hold for
        // the whole process, like the other in-memory limiters.
        state: createNotifyOwnerState(),
      }),
    );
  }

  return {
    promptSections: guidanceSections(modules),
    createRegistry: (context) => createToolRegistryFromModules(modules, context),
  };
}
