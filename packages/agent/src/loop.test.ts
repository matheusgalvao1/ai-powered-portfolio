import { describe, expect, it } from "vitest";
import type { ChatStreamEvent } from "@portfolio/shared";
import type { ToolRegistry } from "@portfolio/tools";
import type { TurnRecord } from "@portfolio/shared";
import { createInitialState, runAgentLoop, withOwnToolCallIds } from "./loop.js";
import type { AgentLoopDeps, AgentMessage, StepResult } from "./types.js";

function fakeRegistry(
  execute: ToolRegistry["execute"] = async () => ({ ok: true, result: { data: 1 } }),
  terminalName?: string,
): ToolRegistry {
  return {
    specs: () => [],
    execute,
    terminalOf: (name) => (name === terminalName ? "question" : undefined),
    labelOf: (name) => (name === "test_tool" ? "Testing a tool" : undefined),
  };
}

type StepCall = { messages: AgentMessage[] };

function makeDeps(
  steps: StepResult[],
  overrides: Partial<AgentLoopDeps> = {},
): { deps: AgentLoopDeps; events: ChatStreamEvent[]; calls: StepCall[] } {
  const events: ChatStreamEvent[] = [];
  const calls: StepCall[] = [];
  let index = 0;

  const deps: AgentLoopDeps = {
    step: async ({ messages, onToken }) => {
      calls.push({ messages: structuredClone(messages) });
      const result = steps[index] ?? { text: "", toolUses: [] };
      index += 1;
      if (result.text) {
        onToken(result.text);
      }
      return result;
    },
    tools: fakeRegistry(),
    maxIterations: 5,
    maxToolCalls: 8,
    ...overrides,
  };

  return { deps, events, calls };
}

const emitInto = (events: ChatStreamEvent[]) => (event: ChatStreamEvent) => events.push(event);

const toolCall = (id: string, name = "test_tool", input: unknown = {}) => ({
  toolUseId: id,
  name,
  input,
});

describe("runAgentLoop", () => {
  it("completes when the response has no tool calls, delivering the streamed text", async () => {
    const { deps, events } = makeDeps([{ text: "He works at CodeSignal.", toolUses: [] }]);

    const state = await runAgentLoop(createInitialState("Where does he work?", []), deps, emitInto(events));

    expect(state.status).toBe("complete");
    expect(state.answer).toBe("He works at CodeSignal.");
    expect(state.truncated).toBe(false);
    expect(events.some((event) => event.type === "token")).toBe(true);
  });

  it("marks the answer truncated when max_tokens cuts the final response", async () => {
    const { deps } = makeDeps([
      { text: "A very long answer that got cut o", toolUses: [], stopReason: "max_tokens" },
    ]);

    const state = await runAgentLoop(createInitialState("Long question?", []), deps, () => {});

    expect(state.status).toBe("complete");
    expect(state.truncated).toBe(true);
    expect(state.answer).toBe("A very long answer that got cut o");
    expect(state.steps).toBe(1);
  });

  it("accumulates token usage across steps, including tool-call steps", async () => {
    const { deps } = makeDeps([
      {
        text: "Checking the requested information.",
        toolUses: [toolCall("t1")],
        usage: { inputTokens: 10, outputTokens: 2 },
      },
      { text: "Done.", toolUses: [], usage: { inputTokens: 15, outputTokens: 3 } },
    ]);

    const state = await runAgentLoop(createInitialState("Question?", []), deps, () => {});

    expect(state.status).toBe("complete");
    expect(state.usage).toEqual({ inputTokens: 25, outputTokens: 5 });
  });

  it("keeps usage at zero when steps report none", async () => {
    const { deps } = makeDeps([{ text: "Done.", toolUses: [] }]);

    const state = await runAgentLoop(createInitialState("Question?", []), deps, () => {});

    expect(state.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it("executes tool calls, appends assistant and tool messages, then completes", async () => {
    const { deps, events, calls } = makeDeps([
      { text: "Let me check that.", toolUses: [toolCall("t1")] },
      { text: "Done.", toolUses: [] },
    ]);

    const state = await runAgentLoop(createInitialState("TS projects?", []), deps, emitInto(events));

    expect(state.status).toBe("complete");
    expect(state.answer).toBe("Done.");
    expect(state.toolCallsUsed).toBe(1);

    const firstStep = calls[0]!;
    expect(firstStep.messages).toHaveLength(1);
    expect(firstStep.messages[0]).toEqual({ role: "user", content: "TS projects?" });

    const secondStep = calls[1]!;
    expect(secondStep.messages).toHaveLength(3);
    expect(secondStep.messages[1]).toMatchObject({
      role: "assistant",
      content: "Let me check that.",
      tool_calls: [{ id: "t1", type: "function", function: { name: "test_tool", arguments: "{}" } }],
    });
    expect(secondStep.messages[2]).toEqual({
      role: "tool",
      tool_call_id: "t1",
      name: "test_tool",
      content: JSON.stringify({ data: 1 }),
    });

    expect(events.filter((event) => event.type === "tool")).toEqual([
      { type: "tool", name: "test_tool", status: "started", toolCallId: "t1", label: "Testing a tool" },
      { type: "tool", name: "test_tool", status: "completed", toolCallId: "t1", label: "Testing a tool" },
    ]);
  });

  it("labels each assistant message and marks only the final one", async () => {
    const { deps, events } = makeDeps([
      { text: "Let me check that.", toolUses: [toolCall("t1")] },
      { text: "Done.", toolUses: [] },
    ]);

    const state = await runAgentLoop(
      createInitialState("Q?", []),
      deps,
      emitInto(events),
    );

    const tokens = events.filter((event) => event.type === "token");
    const boundaries = events.filter((event) => event.type === "message_end");
    expect(tokens).toHaveLength(2);
    expect(boundaries).toHaveLength(2);
    expect(new Set(tokens.map((event) => event.messageId)).size).toBe(2);
    expect(boundaries).toEqual([
      { type: "message_end", messageId: expect.any(String), final: false },
      { type: "message_end", messageId: expect.any(String), final: true },
    ]);
    expect(state.assistantMessages).toEqual([
      { id: expect.any(String), content: "Let me check that.", final: false },
      { id: expect.any(String), content: "Done.", final: true },
    ]);
  });

  it("does not create an assistant text part for a tool-only step", async () => {
    const { deps } = makeDeps([
      { text: "", toolUses: [toolCall("t1")] },
      { text: "Done.", toolUses: [] },
    ]);

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.assistantMessages).toEqual([
      { id: expect.any(String), content: "Done.", final: true },
    ]);
  });

  it("preserves assistant message order across multiple tool cycles", async () => {
    const { deps } = makeDeps([
      { text: "First narration.", toolUses: [toolCall("t1")] },
      { text: "Second narration.", toolUses: [toolCall("t2")] },
      { text: "Final answer.", toolUses: [] },
    ]);

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.assistantMessages.map((part) => part.content)).toEqual([
      "First narration.",
      "Second narration.",
      "Final answer.",
    ]);
    expect(state.assistantMessages.map((part) => part.final)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("does not store a whitespace-only retry response", async () => {
    const { deps } = makeDeps([
      { text: "   ", toolUses: [] },
      { text: "Answer.", toolUses: [] },
    ]);

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.assistantMessages).toHaveLength(1);
    expect(state.assistantMessages[0]).toMatchObject({
      content: "Answer.",
      final: true,
    });
  });

  it("marks a final message truncated when max_tokens cuts it", async () => {
    const { deps, events } = makeDeps([
      { text: "Cut off", toolUses: [], stopReason: "max_tokens" },
    ]);

    await runAgentLoop(createInitialState("Q?", []), deps, emitInto(events));

    expect(
      events.find(
        (event) => event.type === "message_end" && event.final,
      ),
    ).toMatchObject({ truncated: true });
  });

  it("merges adjacent assistant history rows for the model", async () => {
    const { deps, calls } = makeDeps([{ text: "Answer.", toolUses: [] }]);

    await runAgentLoop(
      createInitialState("Follow-up?", [
        { role: "user", content: "First question" },
        { role: "assistant", content: "Narration." },
        { role: "assistant", content: "First answer." },
      ]),
      deps,
      () => {},
    );

    expect(calls[0]?.messages).toEqual([
      { role: "user", content: "First question" },
      { role: "assistant", content: "Narration.\n\nFirst answer." },
      { role: "user", content: "Follow-up?" },
    ]);
  });

  it("records tool failures as tool results without throwing", async () => {
    const { deps, calls } = makeDeps([
      { text: "", toolUses: [toolCall("t1", "broken_tool")] },
      { text: "Answer anyway.", toolUses: [] },
    ]);
    deps.tools = fakeRegistry(async () => ({ ok: false, error: "Unknown tool: broken_tool" }));

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.status).toBe("complete");
    const secondStep = calls[1]!;
    expect(secondStep.messages[2]).toEqual({
      role: "tool",
      tool_call_id: "t1",
      name: "broken_tool",
      content: JSON.stringify({ error: "Unknown tool: broken_tool" }),
    });
  });

  it("stops executing tools past the per-request budget and tells the model to finish", async () => {
    const { deps, calls } = makeDeps([
      { text: "", toolUses: [toolCall("t1"), toolCall("t2"), toolCall("t3")] },
      { text: "Answer.", toolUses: [] },
    ]);
    deps.maxToolCalls = 2;

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.status).toBe("complete");
    expect(state.toolCallsUsed).toBe(2);
    const secondStep = calls[1]!;
    const budgetNote = secondStep.messages.find(
      (message) => message.role === "tool" && message.content.includes("budget"),
    );
    expect(budgetNote).toMatchObject({ tool_call_id: "t3" });
  });

  it("returns max_steps when the model keeps calling tools until the iteration cap", async () => {
    const { deps } = makeDeps(
      [
        { text: "checking", toolUses: [toolCall("t1")] },
        { text: "still checking", toolUses: [toolCall("t2")] },
        { text: "yet again", toolUses: [toolCall("t3")] },
      ],
      { maxIterations: 3 },
    );

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.status).toBe("max_steps");
    expect(state.steps).toBe(3);
    expect(state.answer).toBe("");
  });

  it("retries an empty response once with a system nudge, then completes", async () => {
    const { deps, calls } = makeDeps([
      { text: "", toolUses: [] },
      { text: "Answer.", toolUses: [] },
    ]);

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.status).toBe("complete");
    expect(state.answer).toBe("Answer.");
    const secondStep = calls[1]!;
    expect(secondStep.messages).toHaveLength(2);
    expect(secondStep.messages[1]?.role).toBe("system");
    expect(secondStep.messages[1]?.content).toContain("previous response was empty");
  });

  it("fails the turn through max_steps after two empty responses", async () => {
    const { deps } = makeDeps([
      { text: "", toolUses: [] },
      { text: "", toolUses: [] },
    ]);

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.status).toBe("max_steps");
    expect(state.answer).toBe("");
  });

  it("fails the turn when the provider blocks or refuses the response", async () => {
    for (const stopReason of ["content_filter", "refusal"] as const) {
      const { deps, events } = makeDeps([
        { text: "I cannot help with that.", toolUses: [], stopReason },
      ]);

      const state = await runAgentLoop(
        createInitialState("Q?", []),
        deps,
        emitInto(events),
      );

      expect(state.status).toBe("failed");
      expect(state.answer).toBe("");
      expect(events.filter((event) => event.type === "token")).toHaveLength(1);
    }
  });

  it("fails when the provider reports tool calls but none are parseable", async () => {
    const { deps } = makeDeps([
      { text: "Let me check that.", toolUses: [], stopReason: "tool_calls" },
    ]);

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.status).toBe("failed");
    expect(state.answer).toBe("");
  });

  it("does not execute a tool call truncated by max_tokens", async () => {
    const { deps, events } = makeDeps([
      {
        text: "Checking.",
        toolUses: [toolCall("t1")],
        stopReason: "max_tokens",
      },
    ]);

    const state = await runAgentLoop(createInitialState("Q?", []), deps, emitInto(events));

    expect(state.status).toBe("failed");
    expect(state.toolCallsUsed).toBe(0);
    expect(events.some((event) => event.type === "tool")).toBe(false);
  });

  it("executes tools when the stop reason says stop but calls are present", async () => {
    const { deps } = makeDeps([
      {
        text: "Let me check that.",
        toolUses: [toolCall("t1")],
        stopReason: "stop",
      },
      { text: "Done.", toolUses: [], stopReason: "stop" },
    ]);

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.status).toBe("complete");
    expect(state.toolCallsUsed).toBe(1);
    expect(state.answer).toBe("Done.");
  });

  it("treats an unknown stop reason with text as complete", async () => {
    const { deps } = makeDeps([
      { text: "Answer.", toolUses: [], stopReason: "unknown" },
    ]);

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.status).toBe("complete");
    expect(state.answer).toBe("Answer.");
  });

  it("maps prior conversation into native messages with the user request last", async () => {
    const { deps, calls } = makeDeps([
      { text: "Answer.", toolUses: [] },
    ]);

    await runAgentLoop(
      createInitialState("Follow-up?", [
        { role: "user", content: "First question" },
        { role: "assistant", content: "First answer" },
      ]),
      deps,
      () => {},
    );

    const firstStep = calls[0]!;
    expect(firstStep.messages).toEqual([
      { role: "user", content: "First question" },
      { role: "assistant", content: "First answer" },
      { role: "user", content: "Follow-up?" },
    ]);
  });

  it("builds multimodal content parts for attachments and inlines text files", async () => {
    const { deps, calls } = makeDeps([{ text: "Answer.", toolUses: [] }]);

    await runAgentLoop(
      createInitialState("What is in these files?", [], [
        { name: "notes.txt", mimeType: "text/plain", data: "aGVsbG8=" },
        { name: "photo.png", mimeType: "image/png", data: "aGVsbG8=" },
        { name: "resume.pdf", mimeType: "application/pdf", data: "JVBERi0x" },
      ]),
      deps,
      () => {},
    );

    const firstStep = calls[0]!;
    const userMessage = firstStep.messages[0]!;
    expect(userMessage.role).toBe("user");
    const parts = userMessage.content as Array<Record<string, unknown>>;

    expect(parts).toHaveLength(3);
    expect(parts[0]?.type).toBe("text");
    const text = parts[0]?.text as string;
    expect(text).toContain("What is in these files?");
    expect(text).toContain("[Attached file: notes.txt]");
    expect(text).toContain("<attached_file>\nhello\n</attached_file>");
    expect(text).toContain("[Attached image: photo.png]");
    expect(text).toContain("[Attached PDF: resume.pdf]");
    expect(parts[1]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,aGVsbG8=" },
    });
    expect(parts[2]).toEqual({
      type: "file",
      file: {
        filename: "resume.pdf",
        file_data: "data:application/pdf;base64,JVBERi0x",
      },
    });
  });

  it("ends the turn with a question instead of returning it to the model", async () => {
    const registry = fakeRegistry(
      async () => ({
        ok: true,
        result: { question: "Which project?", options: ["Portfolio", "Tooling"] },
      }),
      "ask_user",
    );
    const { deps, events, calls } = makeDeps(
      [
        {
          text: "One quick question.",
          toolUses: [
            toolCall("call_q", "ask_user", {
              question: "Which project?",
              options: ["Portfolio", "Tooling"],
            }),
          ],
          stopReason: "tool_calls",
        },
      ],
      { tools: registry },
    );

    const state = await runAgentLoop(
      createInitialState("Tell me about your work", []),
      deps,
      emitInto(events),
    );

    expect(state.status).toBe("complete");
    expect(state.answer).toBe("Which project?");
    expect(state.question).toEqual({
      question: "Which project?",
      options: ["Portfolio", "Tooling"],
      toolCallId: "call_q",
    });
    expect(events.some((event) => event.type === "tool")).toBe(false);
    expect(events.find((event) => event.type === "question")).toEqual({
      type: "question",
      questionId: "call_q",
      question: "Which project?",
      options: ["Portfolio", "Tooling"],
    });
    // No second model call: the visitor's reply closes the call next request.
    expect(calls).toHaveLength(1);
    expect(state.messages.some((message) => message.role === "tool")).toBe(false);
  });

  it("reports each step once its tool results exist, then the final answer", async () => {
    const batches: TurnRecord[][] = [];
    const { deps } = makeDeps(
      [
        { text: "Let me check.", toolUses: [toolCall("t1"), toolCall("t2")] },
        { text: "", toolUses: [toolCall("t3")] },
        { text: "Done.", toolUses: [] },
      ],
      { record: (records) => void batches.push(records) },
    );

    await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    const result = JSON.stringify({ data: 1 });
    expect(batches).toEqual([
      [
        {
          role: "assistant",
          content: "Let me check.",
          toolCalls: [
            { id: "t1", name: "test_tool", arguments: "{}" },
            { id: "t2", name: "test_tool", arguments: "{}" },
          ],
        },
        { role: "tool", toolCallId: "t1", name: "test_tool", content: result },
        { role: "tool", toolCallId: "t2", name: "test_tool", content: result },
      ],
      [
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "t3", name: "test_tool", arguments: "{}" }],
        },
        { role: "tool", toolCallId: "t3", name: "test_tool", content: result },
      ],
      [{ role: "assistant", content: "Done." }],
    ]);
  });

  it("reports nothing for a step that never produced its results", async () => {
    const batches: TurnRecord[][] = [];
    const { deps } = makeDeps(
      [{ text: "Checking.", toolUses: [toolCall("t1")] }],
      {
        record: (records) => void batches.push(records),
        tools: fakeRegistry(async () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          throw error;
        }),
      },
    );

    await expect(
      runAgentLoop(createInitialState("Q?", []), deps, () => {}),
    ).rejects.toThrow("aborted");
    expect(batches).toEqual([]);
  });

  it("reports the budget notice as the result of a call that did not run", async () => {
    const batches: TurnRecord[][] = [];
    const { deps } = makeDeps(
      [
        { text: "", toolUses: [toolCall("t1"), toolCall("t2")] },
        { text: "Answer.", toolUses: [] },
      ],
      { record: (records) => void batches.push(records), maxToolCalls: 1 },
    );

    await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(batches[0]?.[0]).toMatchObject({
      toolCalls: [{ id: "t1" }, { id: "t2" }],
    });
    expect(batches[0]?.[2]).toMatchObject({
      role: "tool",
      toolCallId: "t2",
      content: expect.stringContaining("budget"),
    });
  });

  it("reports no blocked, empty or refused response", async () => {
    const batches: TurnRecord[][] = [];
    const { deps } = makeDeps(
      [
        { text: "", toolUses: [] },
        { text: "Sorry.", toolUses: [], stopReason: "refusal" },
      ],
      { record: (records) => void batches.push(records) },
    );

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.status).toBe("failed");
    expect(batches).toEqual([]);
  });

  it("reports a question as an open call, after the calls that ran before it", async () => {
    const batches: TurnRecord[][] = [];
    const registry: ToolRegistry = {
      ...fakeRegistry(async (name) =>
        name === "ask_user"
          ? { ok: true, result: { question: "Which?", options: ["A", "B"] } }
          : { ok: true, result: { data: 1 } },
      ),
      terminalOf: (name) => (name === "ask_user" ? "question" : undefined),
    };
    const { deps } = makeDeps(
      [
        {
          text: "One question.",
          toolUses: [
            toolCall("t1"),
            toolCall("q1", "ask_user"),
            toolCall("t2"),
          ],
        },
      ],
      { record: (records) => void batches.push(records), tools: registry },
    );

    const state = await runAgentLoop(createInitialState("Q?", []), deps, () => {});

    expect(state.question).toEqual({
      question: "Which?",
      options: ["A", "B"],
      toolCallId: "q1",
    });
    // t2 came after the question and never ran, so it is not recorded.
    expect(batches).toEqual([
      [
        {
          role: "assistant",
          content: "One question.",
          toolCalls: [
            { id: "t1", name: "test_tool", arguments: "{}" },
            { id: "q1", name: "ask_user", arguments: "{}" },
          ],
        },
        {
          role: "tool",
          toolCallId: "t1",
          name: "test_tool",
          content: JSON.stringify({ data: 1 }),
        },
      ],
    ]);
  });

  it("replays stored tool exchanges as native tool messages", async () => {
    const { deps, calls } = makeDeps([{ text: "Answer.", toolUses: [] }]);

    await runAgentLoop(
      createInitialState("Follow-up?", [
        { role: "user", content: "First question" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "c1", name: "read_content", arguments: '{"id":"x"}' }],
        },
        { role: "tool", toolCallId: "c1", name: "read_content", content: "{}" },
        { role: "assistant", content: "First answer." },
        { role: "assistant", content: "[marker]" },
      ]),
      deps,
      () => {},
    );

    expect(calls[0]?.messages).toEqual([
      { role: "user", content: "First question" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: { name: "read_content", arguments: '{"id":"x"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "c1", name: "read_content", content: "{}" },
      { role: "assistant", content: "First answer.\n\n[marker]" },
      { role: "user", content: "Follow-up?" },
    ]);
  });

  it("merges earlier text into a row that carries tool calls, never after it", async () => {
    const state = createInitialState("Q?", [
      { role: "assistant", content: "Narration." },
      {
        role: "assistant",
        content: "Looking.",
        toolCalls: [{ id: "c1", name: "read_content", arguments: "{}" }],
      },
      { role: "tool", toolCallId: "c1", name: "read_content", content: "{}" },
    ]);

    expect(state.messages[0]).toMatchObject({
      role: "assistant",
      content: "Narration.\n\nLooking.",
      tool_calls: [{ id: "c1" }],
    });
    expect(state.messages[1]).toMatchObject({ role: "tool", tool_call_id: "c1" });
  });
});

describe("createInitialState without a new message", () => {
  it("ends on the stored answer when the visitor only picked an option", () => {
    const state = createInitialState(null, [
      { role: "user", content: "Tell me about his work" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "q1", name: "ask_user", arguments: "{}" }],
      },
      { role: "tool", toolCallId: "q1", name: "ask_user", content: "Tooling" },
    ]);

    expect(state.messages).toHaveLength(3);
    expect(state.messages.at(-1)).toEqual({
      role: "tool",
      tool_call_id: "q1",
      name: "ask_user",
      content: "Tooling",
    });
  });
});

describe("withOwnToolCallIds", () => {
  it("replaces provider ids with unique ones and keeps everything else", async () => {
    const step = withOwnToolCallIds(async () => ({
      text: "t",
      toolUses: [toolCall("call_0"), toolCall("call_0", "other", { a: 1 })],
      stopReason: "tool_calls",
    }));

    const first = await step({ messages: [], onToken: () => {}, onThinking: () => {} });
    const second = await step({ messages: [], onToken: () => {}, onThinking: () => {} });
    const ids = [...first.toolUses, ...second.toolUses].map((call) => call.toolUseId);

    expect(new Set(ids).size).toBe(4);
    for (const id of ids) {
      expect(id).toMatch(/^call_[0-9a-f]{24}$/);
    }
    expect(first.toolUses[1]).toMatchObject({ name: "other", input: { a: 1 } });
    expect(first.text).toBe("t");
    expect(first.stopReason).toBe("tool_calls");
  });
});
