import type { UiMessage, UiMessageAttachment, UiQuestion } from "./chatTurns.js";

export type ConversationSummary = {
  id: string;
  title: string;
  updatedAt: number;
};

// Display-only persistence: the UI transcript a refresh restores. The
// model-facing conversation lives server-side under sessionId.
export type StoredConversation = {
  version: 2;
  id: string;
  title: string;
  sessionId?: string;
  messages: UiMessage[];
};

const INDEX_KEY = "conversations";
const ACTIVE_KEY = "conversation";
const MAX_CONVERSATIONS = 20;

const conversationKey = (id: string) => `conversation:${id}`;

function safeParse(raw: string | null): unknown {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStatus(value: unknown): value is UiMessage["status"] {
  return (
    value === "pending" ||
    value === "streaming" ||
    value === "done" ||
    value === "error"
  );
}

function asAttachments(value: unknown): UiMessageAttachment[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const attachments = value.flatMap((entry): UiMessageAttachment[] => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      typeof entry.name !== "string" ||
      typeof entry.mimeType !== "string"
    ) {
      return [];
    }
    return [
      {
        id: entry.id,
        name: entry.name,
        mimeType: entry.mimeType,
        ...(typeof entry.dataUrl === "string" ? { dataUrl: entry.dataUrl } : {}),
      },
    ];
  });
  return attachments.length > 0 ? attachments : undefined;
}

function asQuestion(value: unknown): UiQuestion | undefined {
  if (!isRecord(value) || !Array.isArray(value.options)) {
    return undefined;
  }
  const options = value.options.filter(
    (option): option is string => typeof option === "string" && option.length > 0,
  );
  if (options.length < 2) {
    return undefined;
  }
  return {
    options,
    ...(typeof value.selected === "string" ? { selected: value.selected } : {}),
    ...(value.answered === true ? { answered: true } : {}),
    ...(value.other === true ? { other: true } : {}),
  };
}

// Convert the old flat message list into turn-scoped parts. Legacy assistant
// bubbles already merged narration with the answer, so they become one final
// text part; new conversations keep their original boundaries.
export function migrateStoredMessages(raw: unknown[]): UiMessage[] {
  const messages: UiMessage[] = [];
  let currentTurnId = "legacy-turn";
  let sawUser = false;

  raw.forEach((value, index) => {
    if (!isRecord(value)) {
      return;
    }

    const role = value.role;
    const text = typeof value.text === "string" ? value.text : "";
    const status = isStatus(value.status) ? value.status : "done";
    const attachments = asAttachments(value.attachments);

    // Already in the turn-parts shape: keep it, filling only missing fields.
    if (typeof value.turnId === "string" && typeof value.kind === "string") {
      const question = asQuestion(value.question);
      const kind: UiMessage["kind"] =
        value.kind === "question" && question
          ? "question"
          : value.kind === "user" ||
              value.kind === "text" ||
              value.kind === "thinking" ||
              value.kind === "tool" ||
              value.kind === "error" ||
              value.kind === "interrupted"
            ? value.kind
            : "text";
      messages.push({
        id:
          typeof value.id === "string" ? value.id : `restored-${index}`,
        turnId: value.turnId,
        role:
          value.role === "user" ||
          value.role === "error" ||
          value.role === "interrupted"
            ? value.role
            : "assistant",
        kind,
        text,
        status,
        ...(typeof value.final === "boolean" ? { final: value.final } : {}),
        ...(typeof value.toolCallId === "string"
          ? { toolCallId: value.toolCallId }
          : {}),
        ...(typeof value.toolName === "string"
          ? { toolName: value.toolName }
          : {}),
        ...(typeof value.toolLabel === "string"
          ? { toolLabel: value.toolLabel }
          : {}),
        ...(question ? { question } : {}),
        ...(attachments ? { attachments } : {}),
      });
      return;
    }

    const id =
      typeof value.id === "string" ? value.id : `restored-${index}`;

    if (role === "user") {
      currentTurnId = id;
      sawUser = true;
      messages.push({
        id,
        turnId: currentTurnId,
        role: "user",
        kind: "user",
        text,
        status: "done",
        ...(attachments ? { attachments } : {}),
      });
      return;
    }

    if (role === "error") {
      messages.push({
        id,
        turnId: currentTurnId,
        role: "error",
        kind: "error",
        text,
        status: "error",
      });
      return;
    }

    if (role === "interrupted") {
      messages.push({
        id,
        turnId: currentTurnId,
        role: "interrupted",
        kind: "interrupted",
        text: "",
        status: "done",
      });
      return;
    }

    const isWelcome = id === "welcome" || !sawUser;
    messages.push({
      id,
      turnId: isWelcome ? "welcome" : currentTurnId,
      role: "assistant",
      kind: "text",
      text,
      status,
      final: true,
    });
  });

  return messages;
}

function asStoredConversation(
  value: unknown,
  adoptMissingMeta = false,
): StoredConversation | null {
  if (!isRecord(value) || !Array.isArray(value.messages)) {
    return null;
  }

  const id =
    typeof value.id === "string"
      ? value.id
      : adoptMissingMeta
        ? crypto.randomUUID()
        : null;
  const title =
    typeof value.title === "string" && value.title
      ? value.title
      : adoptMissingMeta
        ? "Previous conversation"
        : null;

  if (!id || !title) {
    return null;
  }

  const messages = migrateStoredMessages(value.messages);

  return {
    version: 2,
    id,
    title,
    sessionId:
      typeof value.sessionId === "string" ? value.sessionId : undefined,
    messages,
  };
}

export function loadIndex(): ConversationSummary[] {
  const parsed = safeParse(localStorage.getItem(INDEX_KEY));
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter(
    (entry): entry is ConversationSummary =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as ConversationSummary).id === "string" &&
      typeof (entry as ConversationSummary).title === "string",
  );
}

// Most recent first, capped so the index cannot grow forever.
export function upsertIndex(
  summary: Pick<ConversationSummary, "id" | "title">,
): ConversationSummary[] {
  const next = [
    { ...summary, updatedAt: Date.now() },
    ...loadIndex().filter((entry) => entry.id !== summary.id),
  ].slice(0, MAX_CONVERSATIONS);
  localStorage.setItem(INDEX_KEY, JSON.stringify(next));
  return next;
}

export function removeConversation(id: string): ConversationSummary[] {
  localStorage.removeItem(conversationKey(id));
  const next = loadIndex().filter((entry) => entry.id !== id);
  localStorage.setItem(INDEX_KEY, JSON.stringify(next));
  return next;
}

export function loadConversation(id: string): StoredConversation | null {
  const stored = asStoredConversation(
    safeParse(localStorage.getItem(conversationKey(id))),
  );
  if (!stored || stored.messages.length === 0) {
    return null;
  }
  return stored;
}

export function saveConversation(entry: StoredConversation): void {
  localStorage.setItem(conversationKey(entry.id), JSON.stringify(entry));
}

// The active pointer keeps the exact on-screen state (including "nothing
// active" after New chat) restorable on refresh. Legacy payloads from the
// client-owned-history era are adopted instead of dropped on upgrade.
export function loadActive(): StoredConversation | null {
  const stored = asStoredConversation(
    safeParse(localStorage.getItem(ACTIVE_KEY)),
    true,
  );
  if (!stored || stored.messages.length === 0) {
    return null;
  }
  return stored;
}

export function saveActive(entry: StoredConversation): void {
  localStorage.setItem(ACTIVE_KEY, JSON.stringify(entry));
  saveConversation(entry);
}

export function clearActive(): void {
  localStorage.removeItem(ACTIVE_KEY);
}
