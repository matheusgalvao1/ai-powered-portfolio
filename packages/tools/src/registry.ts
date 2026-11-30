import { z } from "zod";
import type {
  RegisteredTool,
  TerminalToolKind,
  ToolContext,
  ToolModule,
  ToolOutcome,
  ToolSpec,
} from "./types.js";

export type ToolRegistry = {
  specs(): ToolSpec[];
  execute(name: string, rawInput: unknown): Promise<ToolOutcome>;
  // Undefined for ordinary data tools, which feed their result back to the
  // model. Terminal tools end the turn instead.
  terminalOf(name: string): TerminalToolKind | undefined;
  // The user-facing activity label for a tool, sent with tool events so the
  // client never has to keep its own name-to-label map in sync.
  labelOf(name: string): string | undefined;
};

export function createToolRegistry(tools: RegisteredTool[]): ToolRegistry {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  if (byName.size !== tools.length) {
    throw new Error("Duplicate tool name in registry");
  }

  return {
    specs() {
      return tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputJsonSchema: z.toJSONSchema(tool.inputSchema),
      }));
    },

    async execute(name, rawInput) {
      const tool = byName.get(name);
      if (!tool) {
        return { ok: false, error: `Unknown tool: ${name}` };
      }

      const parsed = tool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return {
          ok: false,
          error: `Invalid input for ${name}: ${parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
            .join("; ")}`,
        };
      }

      try {
        const result = await tool.execute(parsed.data);
        return { ok: true, result };
      } catch (error) {
        // Full error stays server-side; the model only ever sees a safe
        // summary (PRD 9.10: tool errors must not expose stack traces).
        console.error(`Tool ${name} failed:`, error);
        return { ok: false, error: `The ${name} tool failed to execute. Answer without it if possible.` };
      }
    },

    terminalOf(name) {
      return byName.get(name)?.terminal;
    },

    labelOf(name) {
      return byName.get(name)?.uiLabel;
    },
  };
}

// One prompt section per registered tool, already in its authored order. The
// registry and the prompt are built from the same module list, so a tool can
// never be advertised without being callable (or vice versa).
export type ToolGuidanceSection = {
  name: string;
  order: number;
  text: string;
};

export function guidanceSections(
  modules: ToolModule[],
): ToolGuidanceSection[] {
  const available = new Set(modules.map(({ definition }) => definition.name));

  return modules
    .map(({ definition }) => {
      const body =
        typeof definition.guidance === "string"
          ? definition.guidance
          : definition.guidance(available);

      // The heading is derived from the tool name rather than repeated inside
      // the guidance, so a rename cannot leave a stale section title.
      return {
        name: definition.name,
        order: definition.order,
        text: `### ${definition.name}\n\n${body}`,
      };
    })
    .sort(
      (left, right) =>
        left.order - right.order || left.name.localeCompare(right.name),
    );
}

export function createToolRegistryFromModules(
  modules: ToolModule[],
  context: ToolContext,
): ToolRegistry {
  return createToolRegistry(modules.map((module) => module.create(context)));
}
