import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { groupTurns, type UiMessage } from "../lib/chatTurns.js";
import { presentTurn } from "../lib/presentation.js";
import { ActivityRow } from "./Message.js";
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
      toolName: "get_contact_information",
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
      />,
    );

    expect(html).toContain("Question?");
    expect(html).toContain("Let me check.");
    expect(html).toContain("Looking up contact info");
    expect(html).toContain("He is available.");
    expect(html.indexOf("Let me check.")).toBeLessThan(
      html.indexOf("Looking up contact info"),
    );
    expect(html.indexOf("Looking up contact info")).toBeLessThan(
      html.indexOf("He is available."),
    );
  });

  it("renders only the final answer in status mode", () => {
    const html = renderToStaticMarkup(
      <Turn
        turn={presentTurn(buildTurn(), "status")}
        hasOrb={false}
        isCompact={false}
      />,
    );

    expect(html).not.toContain("Let me check.");
    expect(html).not.toContain("Looking up contact info");
    expect(html).toContain("He is available.");
  });
});

describe("ActivityRow", () => {
  it("announces active and completed states accessibly", () => {
    const active = renderToStaticMarkup(
      <ActivityRow
        label="Looking up contact info"
        active
        hasOrb={false}
        isCompact={false}
      />,
    );
    const completed = renderToStaticMarkup(
      <ActivityRow
        label="Looking up contact info"
        active={false}
        hasOrb={false}
        isCompact={false}
      />,
    );
    const withOrb = renderToStaticMarkup(
      <ActivityRow
        label="Looking up contact info"
        active
        hasOrb
        isCompact={false}
      />,
    );

    expect(active).toContain('aria-label="Looking up contact info, in progress"');
    expect(active).toContain("message-activity-dot");
    expect(completed).toContain('aria-label="Looking up contact info, completed"');
    expect(completed).toContain("message-activity-check");
    expect(withOrb).toContain("message-activity-orb");
    expect(withOrb).not.toContain("message-activity-dot");
  });
});
