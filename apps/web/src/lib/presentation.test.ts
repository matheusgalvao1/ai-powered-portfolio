import { describe, expect, it } from "vitest";
import { groupTurns, type UiMessage } from "./chatTurns.js";
import { presentTurn, toolLabel } from "./presentation.js";

function userMessage(turnId: string): UiMessage {
  return {
    id: `${turnId}-user`,
    turnId,
    role: "user",
    kind: "user",
    text: "Question?",
    status: "done",
  };
}

function textPart(
  turnId: string,
  id: string,
  text: string,
  status: UiMessage["status"],
  final: boolean,
): UiMessage {
  return {
    id,
    turnId,
    role: "assistant",
    kind: "text",
    text,
    status,
    final,
  };
}

function toolPart(
  turnId: string,
  id: string,
  name: string,
  status: UiMessage["status"],
): UiMessage {
  return {
    id,
    turnId,
    role: "assistant",
    kind: "tool",
    text: "",
    status,
    toolName: name,
    toolLabel: "Searching knowledge base",
    toolCallId: id,
  };
}

function turnFrom(messages: UiMessage[]) {
  const turn = groupTurns(messages)[0];
  if (!turn) {
    throw new Error("missing turn");
  }
  return turn;
}

describe("presentTurn timeline", () => {
  it("renders every assistant message and activity in order", () => {
    const turn = turnFrom([
      userMessage("t1"),
      textPart("t1", "m1", "Let me check.", "done", false),
      toolPart("t1", "call_1", "search_content", "done"),
      textPart("t1", "m2", "He is available.", "done", true),
    ]);

    const view = presentTurn(turn, "timeline");

    expect(view.blocks.map((block) => block.kind)).toEqual([
      "text",
      "activity",
      "text",
    ]);
    expect(view.blocks[1]).toMatchObject({
      label: "Searching knowledge base",
      active: false,
    });
    expect(view.blocks[2]).toMatchObject({
      text: "He is available.",
      final: true,
    });
  });

  it("hides completed thinking but keeps completed tools", () => {
    const turn = turnFrom([
      userMessage("t1"),
      {
        id: "think-1",
        turnId: "t1",
        role: "assistant",
        kind: "thinking",
        text: "",
        status: "done",
      },
      toolPart("t1", "call_1", "search_content", "done"),
      textPart("t1", "m2", "Answer.", "done", true),
    ]);

    const view = presentTurn(turn, "timeline");

    expect(view.blocks.map((block) => block.kind)).toEqual([
      "activity",
      "text",
    ]);
    expect(view.blocks[0]).toMatchObject({
      label: "Searching knowledge base",
    });
  });

  it("labels active thinking as Thinking...", () => {
    const turn = turnFrom([
      userMessage("t1"),
      {
        id: "think-1",
        turnId: "t1",
        role: "assistant",
        kind: "thinking",
        text: "",
        status: "streaming",
      },
    ]);

    const view = presentTurn(turn, "timeline");

    expect(view.blocks[0]).toMatchObject({
      kind: "activity",
      label: "Thinking...",
      active: true,
    });
  });

  it("prefers the server-supplied tool label", () => {
    const part = toolPart("t1", "call_1", "notify_owner", "done");
    part.toolLabel = "Passing along your note";
    const turn = turnFrom([userMessage("t1"), part]);

    const view = presentTurn(turn, "timeline");

    expect(view.blocks[0]).toMatchObject({
      kind: "activity",
      label: "Passing along your note",
    });
  });
});

describe("presentTurn status", () => {
  it("shows the active tool instead of the earlier narration", () => {
    const turn = turnFrom([
      userMessage("t1"),
      textPart("t1", "m1", "Let me check.", "done", false),
      toolPart("t1", "call_1", "search_content", "streaming"),
    ]);

    const view = presentTurn(turn, "status");

    expect(view.blocks).toHaveLength(1);
    expect(view.blocks[0]).toMatchObject({
      kind: "activity",
      label: "Searching knowledge base",
      active: true,
    });
  });

  it("shows only the latest answer text while it streams", () => {
    const turn = turnFrom([
      userMessage("t1"),
      textPart("t1", "m1", "Narration.", "done", false),
      toolPart("t1", "call_1", "search_content", "done"),
      textPart("t1", "m2", "He is available.", "streaming", false),
    ]);

    const view = presentTurn(turn, "status");

    expect(view.blocks).toHaveLength(1);
    expect(view.blocks[0]).toMatchObject({
      kind: "text",
      text: "He is available.",
    });
  });

  it("shows only the final answer after completion", () => {
    const turn = turnFrom([
      userMessage("t1"),
      textPart("t1", "m1", "Narration.", "done", false),
      toolPart("t1", "call_1", "search_content", "done"),
      textPart("t1", "m2", "Answer.", "done", true),
    ]);

    const view = presentTurn(turn, "status");

    expect(view.blocks).toEqual([
      {
        kind: "text",
        id: "m2",
        text: "Answer.",
        final: true,
        streaming: false,
      },
    ]);
  });

  it("renders a single error or interruption block", () => {
    const errorTurn = groupTurns([
      userMessage("t1"),
      {
        id: "e1",
        turnId: "t1",
        role: "error",
        kind: "error",
        text: "Nope",
        status: "error",
      },
    ])[0];

    const interruptedTurn = groupTurns([
      userMessage("t2"),
      {
        id: "i1",
        turnId: "t2",
        role: "interrupted",
        kind: "interrupted",
        text: "",
        status: "done",
      },
    ])[0];

    expect(
      errorTurn ? presentTurn(errorTurn, "status").blocks : [],
    ).toEqual([{ kind: "error", id: "e1", text: "Nope" }]);
    expect(
      interruptedTurn ? presentTurn(interruptedTurn, "status").blocks : [],
    ).toEqual([{ kind: "interrupted", id: "i1" }]);
  });
});

describe("toolLabel", () => {
  it("falls back to the raw name when no server label is present", () => {
    expect(toolLabel("search_content")).toBe("Using search_content");
    expect(toolLabel(undefined)).toBe("Using a tool");
  });
});

function questionPart(
  turnId: string,
  id: string,
  text: string,
  options: string[],
  extra: Partial<NonNullable<UiMessage["question"]>> = {},
): UiMessage {
  return {
    id,
    turnId,
    role: "assistant",
    kind: "question",
    text,
    status: "done",
    question: { options, ...extra },
  };
}

describe("presentTurn questions", () => {
  it("keeps the welcome greeting and starter question in status mode", () => {
    const turn = turnFrom([
      {
        id: "welcome",
        turnId: "welcome",
        role: "assistant",
        kind: "text",
        text: "Hi!",
        status: "done",
        final: true,
      },
      questionPart("welcome", "welcome-question", "Where to start?", [
        "Experience",
        "Projects",
      ]),
    ]);

    const view = presentTurn(turn, "status");

    expect(view.blocks.map((block) => block.kind)).toEqual(["text", "question"]);
  });

  it("keeps the question card and its options in the timeline", () => {
    const turn = turnFrom([
      userMessage("t1"),
      questionPart("t1", "q1", "Which project?", ["Portfolio", "Tooling"]),
    ]);

    expect(presentTurn(turn, "timeline").blocks).toEqual([
      {
        kind: "question",
        id: "q1",
        text: "Which project?",
        options: ["Portfolio", "Tooling"],
        answered: false,
        other: false,
      },
    ]);
  });

  it("marks only a freshly arrived card for its entrance", () => {
    const fresh = {
      ...questionPart("t1", "q1", "Which project?", ["Portfolio"]),
      animate: true,
    };
    const turn = turnFrom([userMessage("t1"), fresh]);

    expect(presentTurn(turn, "timeline").blocks[0]).toMatchObject({
      kind: "question",
      animate: true,
    });
  });

  it("shows the question in status mode instead of earlier narration", () => {
    const turn = turnFrom([
      userMessage("t1"),
      textPart("t1", "m1", "Narration.", "done", false),
      questionPart("t1", "q1", "Which project?", ["Portfolio", "Tooling"], {
        selected: "Tooling",
        answered: true,
      }),
    ]);

    const view = presentTurn(turn, "status");

    expect(view.blocks).toHaveLength(1);
    expect(view.blocks[0]).toMatchObject({
      kind: "question",
      text: "Which project?",
      selected: "Tooling",
      answered: true,
    });
  });
});
