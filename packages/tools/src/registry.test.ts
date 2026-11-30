import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createToolRegistry,
  createToolRegistryFromModules,
  guidanceSections,
} from "./registry.js";
import type { ToolDefinition, ToolModule } from "./types.js";

const CONTEXT = { sessionId: "session-1", clientKey: "client-1" };

function toolModule(
  definition: Partial<ToolDefinition> & { name: string },
  execute: () => unknown = () => null,
): ToolModule {
  const resolved: ToolDefinition = {
    description: `${definition.name} description`,
    uiLabel: `Using ${definition.name}`,
    guidance: `### ${definition.name}\n\n- Rules.\n\n`,
    order: 0,
    inputSchema: z.object({}),
    ...definition,
  };

  return {
    definition: resolved,
    create: (context) => ({
      ...resolved,
      execute: () => ({ ...(execute() as object), context }),
    }),
  };
}

describe("guidanceSections", () => {
  it("orders sections by the order each tool declares", () => {
    const sections = guidanceSections([
      toolModule({ name: "later", order: 20 }),
      toolModule({ name: "earlier", order: 10 }),
    ]);

    expect(sections.map((section) => section.name)).toEqual([
      "earlier",
      "later",
    ]);
  });

  it("gives function guidance the names of the registered tools", () => {
    const sections = guidanceSections([
      toolModule({
        name: "a",
        order: 10,
        guidance: (available) =>
          available.has("b") ? "sees b\n\n" : "alone\n\n",
      }),
      toolModule({ name: "b", order: 20 }),
    ]);

    expect(sections[0]?.text).toBe("sees b\n\n");
  });
});

describe("createToolRegistryFromModules", () => {
  it("builds every tool with the same turn context", async () => {
    const registry = createToolRegistryFromModules(
      [toolModule({ name: "a" }), toolModule({ name: "b" })],
      CONTEXT,
    );

    expect(registry.specs().map((spec) => spec.name)).toEqual(["a", "b"]);
    await expect(registry.execute("a", {})).resolves.toEqual({
      ok: true,
      result: { context: CONTEXT },
    });
  });

  it("rejects two modules that claim the same tool name", () => {
    const tool = toolModule({ name: "duplicate" }).create(CONTEXT);

    expect(() => createToolRegistry([tool, tool])).toThrow(/Duplicate tool name/);
  });
});
