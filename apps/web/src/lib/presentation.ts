import type { TurnGroup, UiMessage } from "./chatTurns.js";

export type PresentationMode = "timeline" | "status";

// Tool events carry a server-supplied label (each tool declares `uiLabel` in
// @portfolio/tools). This is only the fallback for old events or an unknown
// tool, so the client keeps no per-tool knowledge.
export function toolLabel(name: string | undefined): string {
  return name ? `Using ${name}` : "Using a tool";
}

export type PresentedBlock =
  | {
      kind: "text";
      id: string;
      text: string;
      final: boolean;
      streaming: boolean;
    }
  | {
      kind: "activity";
      id: string;
      activity: "thinking" | "tool";
      label: string;
      active: boolean;
    }
  | {
      kind: "question";
      id: string;
      text: string;
      options: string[];
      selected?: string;
      answered: boolean;
      // Answered in the visitor's own words rather than by picking an option.
      other: boolean;
      // A newly arrived card reveals its text and options; restored ones are
      // shown at rest.
      animate?: boolean;
    }
  | { kind: "error"; id: string; text: string }
  | { kind: "interrupted"; id: string };

export type PresentedTurn = {
  id: string;
  user: UiMessage | null;
  blocks: PresentedBlock[];
  status: TurnGroup["status"];
};

function textBlock(message: UiMessage): PresentedBlock {
  return {
    kind: "text",
    id: message.id,
    text: message.text,
    final: message.final === true,
    streaming: message.status === "pending" || message.status === "streaming",
  };
}

function activityBlock(message: UiMessage): PresentedBlock {
  return {
    kind: "activity",
    id: message.id,
    activity: message.kind === "thinking" ? "thinking" : "tool",
    label:
      message.kind === "thinking"
        ? "Thinking..."
        : (message.toolLabel ?? toolLabel(message.toolName)),
    active:
      message.status === "pending" || message.status === "streaming",
  };
}

// Thinking is transient; completed thinking rows left in older transcripts
// should not be rendered. Completed tools stay visible.
function isVisibleActivity(message: UiMessage): boolean {
  return (
    message.kind === "tool" ||
    (message.kind === "thinking" && message.status !== "done")
  );
}

function terminalBlock(message: UiMessage): PresentedBlock | null {
  if (message.kind === "error") {
    return { kind: "error", id: message.id, text: message.text };
  }
  if (message.kind === "interrupted") {
    return { kind: "interrupted", id: message.id };
  }
  return null;
}

function isQuestionMessage(
  message: UiMessage,
): message is UiMessage & { question: NonNullable<UiMessage["question"]> } {
  return message.kind === "question" && message.question !== undefined;
}

function questionBlock(message: UiMessage): PresentedBlock | null {
  if (!isQuestionMessage(message)) {
    return null;
  }
  return {
    kind: "question",
    id: message.id,
    text: message.text,
    options: message.question.options,
    ...(message.question.selected ? { selected: message.question.selected } : {}),
    answered: message.question.answered === true,
    other: message.question.other === true,
    ...(message.animate ? { animate: true } : {}),
  };
}

function presentTimeline(turn: TurnGroup): PresentedBlock[] {
  const blocks: PresentedBlock[] = [];
  for (const item of turn.items) {
    const terminal = terminalBlock(item);
    if (terminal) {
      blocks.push(terminal);
    } else if (item.kind === "text") {
      if (item.text.trim().length > 0) {
        blocks.push(textBlock(item));
      }
    } else if (item.kind === "question") {
      const question = questionBlock(item);
      if (question) {
        blocks.push(question);
      }
    } else if (isVisibleActivity(item)) {
      blocks.push(activityBlock(item));
    }
  }
  return blocks;
}

// Pattern 1: one ephemeral status line plus the latest answer text. Earlier
// narration disappears as soon as another activity or answer starts.
function presentStatus(turn: TurnGroup): PresentedBlock[] {
  // The welcome turn pairs the greeting with its starter question, so keep
  // both: the greeting is the first impression, the card is the next action.
  if (turn.id === "welcome") {
    return presentTimeline(turn);
  }

  const terminal = turn.items.find(
    (item) => item.kind === "error" || item.kind === "interrupted",
  );
  if (terminal) {
    const block = terminalBlock(terminal);
    return block ? [block] : [];
  }

  // A question is the last thing in its turn and must stay actionable.
  const lastQuestion = turn.items.findLast(isQuestionMessage);
  if (lastQuestion) {
    const block = questionBlock(lastQuestion);
    if (block) {
      return [block];
    }
  }

  const lastTextIndex = turn.items.findLastIndex(
    (item) => item.kind === "text" && item.text.trim().length > 0,
  );
  const lastActivityIndex = turn.items.findLastIndex(isVisibleActivity);
  const lastText = lastTextIndex >= 0 ? turn.items[lastTextIndex] : undefined;
  const lastActivity =
    lastActivityIndex >= 0 ? turn.items[lastActivityIndex] : undefined;

  const blocks: PresentedBlock[] = [];

  // While an activity is the newest thing on screen, it replaces the
  // provisional answer text. Once newer text arrives, the activity disappears.
  if (lastActivity && lastActivityIndex > lastTextIndex) {
    blocks.push(activityBlock(lastActivity));
  } else if (lastText && lastText.kind === "text") {
    blocks.push(textBlock(lastText));
  }

  return blocks;
}

export function presentTurn(
  turn: TurnGroup,
  mode: PresentationMode,
): PresentedTurn {
  return {
    id: turn.id,
    user: turn.user,
    blocks: mode === "timeline" ? presentTimeline(turn) : presentStatus(turn),
    status: turn.status,
  };
}

function configuredMode(): PresentationMode {
  if (typeof window !== "undefined") {
    const override = new URLSearchParams(window.location.search).get(
      "presentation",
    );
    if (override === "timeline" || override === "status") {
      return override;
    }
  }

  const configured = import.meta.env.VITE_TURN_PRESENTATION;
  return configured === "timeline" ? "timeline" : "status";
}

// Status is the default. Set VITE_TURN_PRESENTATION=timeline at build time, or
// append ?presentation=timeline locally, to use the timeline. The stored
// transcript is identical either way.
export const TURN_PRESENTATION: PresentationMode = configuredMode();
