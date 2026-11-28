import type { ChatStreamEvent } from "@portfolio/shared";

// Attachments keep their dataUrl only for the live session so previews render;
// persistence strips it to stay within the localStorage quota.
export type UiMessageAttachment = {
  id: string;
  name: string;
  mimeType: string;
  dataUrl?: string;
};

export type UiMessageKind =
  | "user"
  | "text"
  | "thinking"
  | "tool"
  | "error"
  | "interrupted";

export type UiMessageStatus = "pending" | "streaming" | "done" | "error";

export type UiMessage = {
  id: string;
  // Groups every visible part of one user turn (question + assistant work).
  turnId: string;
  role: "user" | "assistant" | "error" | "interrupted";
  kind: UiMessageKind;
  text: string;
  status: UiMessageStatus;
  // Set on text parts closed by message_end.
  final?: boolean;
  toolCallId?: string;
  toolName?: string;
  attachments?: UiMessageAttachment[];
};

export type TurnGroupStatus = "streaming" | "done" | "error" | "interrupted";

export type TurnGroup = {
  id: string;
  user: UiMessage | null;
  items: UiMessage[];
  status: TurnGroupStatus;
};

const WELCOME_ID = "welcome";

export function welcomeMessage(): UiMessage {
  return {
    id: WELCOME_ID,
    turnId: WELCOME_ID,
    role: "assistant",
    kind: "text",
    text: "",
    status: "streaming",
    final: true,
  };
}

// A lightweight placeholder created when a message is sent, so the turn is
// immediately "streaming" and the orb has somewhere to render while the
// first model/tool event is still in flight. It is empty, hidden by the
// presentation layer, and removed on completion.
export function pendingAssistantMessage(turnId: string): UiMessage {
  return {
    id: `${turnId}:pending`,
    turnId,
    role: "assistant",
    kind: "text",
    text: "",
    status: "pending",
    final: false,
  };
}

export function isWelcomeTurnId(turnId: string): boolean {
  return turnId === WELCOME_ID;
}

function legacyPartId(turnId: string): string {
  return `${turnId}:legacy-text`;
}

function assistantTurnItems(messages: UiMessage[], turnId: string): UiMessage[] {
  return messages.filter(
    (message) =>
      message.turnId === turnId &&
      (message.kind === "text" ||
        message.kind === "thinking" ||
        message.kind === "tool"),
  );
}

function withoutAssistantItems(messages: UiMessage[], turnId: string): UiMessage[] {
  return messages.filter(
    (message) =>
      message.turnId !== turnId ||
      (message.kind !== "text" &&
        message.kind !== "thinking" &&
        message.kind !== "tool"),
  );
}

// Append a streamed text delta. Older APIs do not send messageId, so all of
// their deltas land in one legacy part and the UI keeps the previous merged
// behavior.
export function appendToken(
  messages: UiMessage[],
  turnId: string,
  messageId: string | undefined,
  value: string,
): UiMessage[] {
  const partId = messageId ?? legacyPartId(turnId);
  const index = messages.findLastIndex(
    (message) =>
      message.turnId === turnId &&
      message.kind === "text" &&
      message.id === partId,
  );

  if (index === -1) {
    return [
      ...messages,
      {
        id: partId,
        turnId,
        role: "assistant",
        kind: "text",
        text: value,
        status: "streaming",
        final: false,
      },
    ];
  }

  return messages.map((message, messageIndex) =>
    messageIndex === index
      ? { ...message, text: message.text + value, status: "streaming" }
      : message,
  );
}

export function applyMessageEnd(
  messages: UiMessage[],
  turnId: string,
  event: Extract<ChatStreamEvent, { type: "message_end" }>,
): UiMessage[] {
  return messages.map((message) =>
    message.turnId === turnId &&
    message.kind === "text" &&
    message.id === event.messageId
      ? {
          ...message,
          status: "done",
          final: event.final,
        }
      : message,
  );
}

export function applyThinking(
  messages: UiMessage[],
  turnId: string,
  status: "started" | "stopped",
): UiMessage[] {
  if (status === "started") {
    // Coalesce consecutive thinking events into one row. Providers sometimes
    // toggle reasoning between empty content chunks; each toggle must not add
    // another "Thinking" line.
    const lastIndex = messages.length - 1;
    const last = messages[lastIndex];
    if (last && last.turnId === turnId && last.kind === "thinking") {
      return messages.map((message, messageIndex) =>
        messageIndex === lastIndex
          ? { ...message, status: "streaming" }
          : message,
      );
    }

    return [
      ...messages,
      {
        id: `${turnId}:thinking:${messages.length}`,
        turnId,
        role: "assistant",
        kind: "thinking",
        text: "",
        status: "streaming",
      },
    ];
  }

  const index = messages.findLastIndex(
    (message) =>
      message.turnId === turnId &&
      message.kind === "thinking" &&
      message.status === "streaming",
  );
  if (index === -1) {
    return messages;
  }
  // Thinking is transient: once the model stops reasoning, drop the row
  // instead of leaving a completed "Thinking" line in the transcript.
  return messages.filter((_, messageIndex) => messageIndex !== index);
}

export function applyTool(
  messages: UiMessage[],
  turnId: string,
  event: Extract<ChatStreamEvent, { type: "tool" }>,
): UiMessage[] {
  if (event.status === "started") {
    return [
      ...messages,
      {
        id: `${turnId}:tool:${event.toolCallId ?? messages.length}`,
        turnId,
        role: "assistant",
        kind: "tool",
        text: "",
        status: "streaming",
        toolCallId: event.toolCallId,
        toolName: event.name,
      },
    ];
  }

  const index = messages.findLastIndex(
    (message) =>
      message.turnId === turnId &&
      message.kind === "tool" &&
      message.status === "streaming" &&
      (event.toolCallId === undefined ||
        message.toolCallId === event.toolCallId) &&
      message.toolName === event.name,
  );

  if (index === -1) {
    return [
      ...messages,
      {
        id: `${turnId}:tool:${event.toolCallId ?? messages.length}`,
        turnId,
        role: "assistant",
        kind: "tool",
        text: "",
        status: "done",
        toolCallId: event.toolCallId,
        toolName: event.name,
      },
    ];
  }

  return messages.map((message, messageIndex) =>
    messageIndex === index ? { ...message, status: "done" } : message,
  );
}

export function completeTurn(messages: UiMessage[], turnId: string): UiMessage[] {
  // Older APIs do not send message_end, so completion is also the fallback
  // signal that the last non-empty text was the answer.
  const lastTextIndex = messages.findLastIndex(
    (message) =>
      message.turnId === turnId &&
      message.kind === "text" &&
      message.text.trim().length > 0,
  );

  return messages
    .map((message, index): UiMessage =>
      message.turnId === turnId
        ? {
            ...message,
            status: message.status === "error" ? "error" : "done",
            ...(index === lastTextIndex && message.kind === "text"
              ? { final: true }
              : {}),
          }
        : message,
    )
    .filter(
      (message) =>
        message.turnId !== turnId ||
        message.kind !== "text" ||
        message.text.trim().length > 0,
    );
}

export function failTurn(
  messages: UiMessage[],
  turnId: string,
  text: string,
): UiMessage[] {
  return [
    ...withoutAssistantItems(messages, turnId),
    {
      id: `${turnId}:error`,
      turnId,
      role: "error",
      kind: "error",
      text,
      status: "error",
    },
  ];
}

export function interruptTurn(messages: UiMessage[], turnId: string): UiMessage[] {
  return [
    ...withoutAssistantItems(messages, turnId),
    {
      id: `${turnId}:interrupted`,
      turnId,
      role: "interrupted",
      kind: "interrupted",
      text: "",
      status: "done",
    },
  ];
}

export function groupTurns(messages: UiMessage[]): TurnGroup[] {
  const groups: TurnGroup[] = [];
  const byId = new Map<string, TurnGroup>();

  for (const message of messages) {
    let group = byId.get(message.turnId);
    if (!group) {
      group = {
        id: message.turnId,
        user: null,
        items: [],
        status: "done",
      };
      byId.set(message.turnId, group);
      groups.push(group);
    }

    if (message.kind === "user") {
      group.user = message;
    } else {
      group.items.push(message);
    }
  }

  for (const group of groups) {
    if (group.items.some((item) => item.kind === "error")) {
      group.status = "error";
    } else if (group.items.some((item) => item.kind === "interrupted")) {
      group.status = "interrupted";
    } else if (
      group.items.some(
        (item) => item.status === "pending" || item.status === "streaming",
      )
    ) {
      group.status = "streaming";
    } else {
      group.status = "done";
    }
  }

  return groups;
}

// A turn is only durable once every message in it finished. If the page dies
// mid-stream, the trailing turn is dropped here so what the user sees after a
// reload matches exactly what the model will remember.
export function trimIncompleteTurn(messages: UiMessage[]): UiMessage[] {
  const groups = groupTurns(messages);
  const last = groups[groups.length - 1];
  if (!last || isWelcomeTurnId(last.id)) {
    return messages;
  }

  if (last.status === "streaming" || last.items.length === 0) {
    return messages.filter((message) => message.turnId !== last.id);
  }

  return messages;
}

// Exported for tests and for the conversation-store migration.
export function assistantItemCount(messages: UiMessage[], turnId: string): number {
  return assistantTurnItems(messages, turnId).length;
}
