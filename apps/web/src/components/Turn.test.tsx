import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { groupTurns, type UiMessage } from "../lib/chatTurns.js";
import { presentTurn } from "../lib/presentation.js";
import {
  ActivityRow,
  assistantOrbState,
} from "./Message.js";
import { Turn } from "./Turn.js";

function buildTurn() {
  const messages: UiMessage[] = [
    {
      id: "u1",
      turnId: "t1",
      role: "user",
      kind: "user",
      text: "Question?",
      status: "done",
    },
    {
      id: "m1",
      turnId: "t1",
      role: "assistant",
      kind: "text",
      text: "Let me check.",
      status: "done",
      final: false,
    },
    {
      id: "call_1",
      turnId: "t1",
      role: "assistant",
      kind: "tool",
      text: "",
      status: "done",
      toolName: "search_content",
      toolLabel: "Searching knowledge base",
      toolCallId: "call_1",
    },
    {
      id: "m2",
      turnId: "t1",
      role: "assistant",
      kind: "text",
      text: "He is available.",
      status: "done",
      final: true,
    },
  ];

  return groupTurns(messages)[0]!;
}

describe("Turn", () => {
  it("renders the ordered timeline", () => {
    const html = renderToStaticMarkup(
      <Turn
        turn={presentTurn(buildTurn(), "timeline")}
        hasOrb={false}
        isCompact={false}
        onAnswer={() => {}}
        onOther={() => {}}
        answerDisabled={false}
      />,
    );

    expect(html).toContain("Question?");
    expect(html).toContain("Let me check.");
    expect(html).toContain("Searching knowledge base");
    expect(html).toContain("He is available.");
    expect(html.indexOf("Let me check.")).toBeLessThan(
      html.indexOf("Searching knowledge base"),
    );
    expect(html.indexOf("Searching knowledge base")).toBeLessThan(
      html.indexOf("He is available."),
    );
  });

  it("renders a question as option buttons", () => {
    const turn = groupTurns([
      {
        id: "u1",
        turnId: "t1",
        role: "user",
        kind: "user",
        text: "Tell me about a project",
        status: "done",
      },
      {
        id: "q1",
        turnId: "t1",
        role: "assistant",
        kind: "question",
        text: "Which project?",
        status: "done",
        question: { options: ["Portfolio", "Tooling"] },
      },
    ])[0]!;

    const html = renderToStaticMarkup(
      <Turn
        turn={presentTurn(turn, "timeline")}
        hasOrb={false}
        isCompact={false}
        onAnswer={() => {}}
        onOther={() => {}}
        answerDisabled={false}
      />,
    );

    expect(html).toContain("Which project?");
    expect(html).toContain("Portfolio");
    expect(html).toContain("Tooling");
    expect(html).toContain("Other (type on the chat)");
    expect(html).toContain(">C</span>");
    expect(html).toContain("question-option");
    expect(html).not.toContain("disabled");
  });

  it("marks the Other row when the visitor answered in their own words", () => {
    const turn = groupTurns([
      {
        id: "u1",
        turnId: "t1",
        role: "user",
        kind: "user",
        text: "Tell me about a project",
        status: "done",
      },
      {
        id: "q1",
        turnId: "t1",
        role: "assistant",
        kind: "question",
        text: "Which project?",
        status: "done",
        question: {
          options: ["Portfolio", "Tooling"],
          answered: true,
          other: true,
        },
      },
    ])[0]!;

    const html = renderToStaticMarkup(
      <Turn
        turn={presentTurn(turn, "timeline")}
        hasOrb={false}
        isCompact={false}
        onAnswer={() => {}}
        onOther={() => {}}
        answerDisabled={false}
      />,
    );

    // The reply itself is the user message after the card, so the card only
    // shows which row was used.
    expect(html).toMatch(
      /class="question-option selected"[^>]*aria-pressed="true"[^>]*>.*Other \(type on the chat\)/s,
    );
    expect(html).not.toContain("Answered in your next message.");
    expect(html).toContain("disabled");
  });

  it("parks the orb beside the question card", () => {
    const turn = groupTurns([
      {
        id: "u1",
        turnId: "t1",
        role: "user",
        kind: "user",
        text: "Tell me about a project",
        status: "done",
      },
      {
        id: "q1",
        turnId: "t1",
        role: "assistant",
        kind: "question",
        text: "Which project?",
        status: "done",
        question: { options: ["Portfolio", "Tooling"] },
      },
    ])[0]!;

    const html = renderToStaticMarkup(
      <Turn
        turn={presentTurn(turn, "timeline")}
        hasOrb
        isCompact={false}
        onAnswer={() => {}}
        onOther={() => {}}
        answerDisabled={false}
      />,
    );

    expect(html).toContain("message assistant question last");
    expect(html).toContain("message-activity");
  });

  it("keeps a question card close to the text that owns the orb", () => {
    const turn = groupTurns([
      {
        id: "welcome",
        turnId: "welcome",
        role: "assistant",
        kind: "text",
        text: "Welcome!",
        status: "done",
        final: true,
      },
      {
        id: "q1",
        turnId: "welcome",
        role: "assistant",
        kind: "question",
        text: "Which project?",
        status: "done",
        question: { options: ["Portfolio", "Tooling"] },
      },
    ])[0]!;

    const html = renderToStaticMarkup(
      <Turn
        turn={presentTurn(turn, "timeline")}
        hasOrb
        isCompact={false}
        onAnswer={() => {}}
        onOther={() => {}}
        answerDisabled={false}
      />,
    );

    expect(html).toContain("message assistant last compact");
  });

  it("keeps the orb with narration before a tool call", () => {
    const html = renderToStaticMarkup(
      <Turn
        turn={presentTurn(buildTurn(), "timeline")}
        hasOrb
        isCompact={false}
        onAnswer={() => {}}
        onOther={() => {}}
        answerDisabled={false}
      />,
    );

    const lastClass = html.indexOf("message assistant last");
    const orb = html.indexOf("message-activity");
    const narration = html.indexOf("Let me check.");

    expect(lastClass).toBeGreaterThan(-1);
    expect(orb).toBeGreaterThan(lastClass);
    expect(orb).toBeLessThan(narration);
    // Only the top text block hosts the orb, not the later tool/answer blocks.
    expect(html.indexOf("message assistant last", lastClass + 1)).toBe(-1);
  });

  it("renders only the final answer in status mode", () => {
    const html = renderToStaticMarkup(
      <Turn
        turn={presentTurn(buildTurn(), "status")}
        hasOrb={false}
        isCompact={false}
        onAnswer={() => {}}
        onOther={() => {}}
        answerDisabled={false}
      />,
    );

    expect(html).not.toContain("Let me check.");
    expect(html).not.toContain("Searching knowledge base");
    expect(html).toContain("He is available.");
  });
});

describe("ActivityRow", () => {
  it("shows a tool icon while a tool runs and a check when it completes", () => {
    const active = renderToStaticMarkup(
      <ActivityRow
        activity="tool"
        label="Searching knowledge base"
        active
        hasOrb={false}
        isCompact={false}
      />,
    );
    const completed = renderToStaticMarkup(
      <ActivityRow
        activity="tool"
        label="Searching knowledge base"
        active={false}
        hasOrb={false}
        isCompact={false}
      />,
    );
    const withOrb = renderToStaticMarkup(
      <ActivityRow
        activity="tool"
        label="Searching knowledge base"
        active
        hasOrb
        isCompact={false}
      />,
    );

    expect(active).toContain('aria-label="Searching knowledge base, in progress"');
    expect(active).toContain("message-activity-tool");
    expect(completed).toContain('aria-label="Searching knowledge base, completed"');
    expect(completed).toContain("message-activity-check");
    expect(withOrb).toContain("message-activity");
    expect(withOrb).toContain("message-activity-tool");
  });

  it("renders thinking as a label without a bullet", () => {
    const html = renderToStaticMarkup(
      <ActivityRow
        activity="thinking"
        label="Thinking..."
        active
        hasOrb={false}
        isCompact={false}
      />,
    );

    expect(html).toContain("Thinking...");
    expect(html).not.toContain("message-activity-tool");
    expect(html).not.toContain("message-activity-check");
  });
});

describe("orb state mapping", () => {
  it("keeps one orb shape and changes motion by state", () => {
    expect(assistantOrbState("pending", false)).toBe("connecting");
    expect(assistantOrbState("streaming", false)).toBe("connecting");
    expect(assistantOrbState("streaming", true)).toBe("connecting");
    expect(assistantOrbState("done", true)).toBe("connecting");
    expect(assistantOrbState("done", false)).toBe("solving");
  });
});
