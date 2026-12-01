import { beforeEach, describe, expect, it } from "vitest";
import {
  loadActive,
  migrateStoredMessages,
  saveActive,
  type StoredConversation,
} from "./conversationStore.js";
import { welcomeMessage, type UiMessage } from "./chatTurns.js";

function userMessage(turnId: string, text: string): UiMessage {
  return {
    id: `${turnId}-user`,
    turnId,
    role: "user",
    kind: "user",
    text,
    status: "done",
  };
}

function textPart(
  turnId: string,
  id: string,
  text: string,
  final: boolean,
): UiMessage {
  return {
    id,
    turnId,
    role: "assistant",
    kind: "text",
    text,
    status: "done",
    final,
  };
}

class MemoryStorage {
  private values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  clear(): void {
    this.values.clear();
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
  });
});

describe("migrateStoredMessages", () => {
  it("converts the legacy flat transcript into ordered turn parts", () => {
    const migrated = migrateStoredMessages([
      { id: "welcome", role: "assistant", text: "Hi", status: "done" },
      { id: "u1", role: "user", text: "Q1", status: "done" },
      {
        id: "a1",
        role: "assistant",
        text: "Merged narration and answer.",
        status: "done",
        activity: null,
      },
      { id: "u2", role: "user", text: "Q2", status: "done" },
      { id: "a2", role: "assistant", text: "A2", status: "done" },
    ]);

    expect(migrated[0]).toMatchObject({
      id: "welcome",
      turnId: "welcome",
      kind: "text",
      final: true,
    });
    expect(migrated[1]).toMatchObject({
      turnId: "u1",
      kind: "user",
    });
    expect(migrated[2]).toMatchObject({
      turnId: "u1",
      kind: "text",
      final: true,
    });
    expect(migrated[3]).toMatchObject({
      turnId: "u2",
      kind: "user",
    });
    expect(migrated[4]).toMatchObject({
      turnId: "u2",
      kind: "text",
      final: true,
    });
  });

  it("preserves the new turn-parts shape", () => {
    const messages: UiMessage[] = [
      welcomeMessage(),
      userMessage("t1", "Q"),
      textPart("t1", "m1", "Narration.", false),
      textPart("t1", "m2", "Answer.", true),
    ];

    expect(migrateStoredMessages(messages)).toEqual(messages);
  });

  it("preserves a question card and its selection", () => {
    const messages: UiMessage[] = [
      userMessage("t1", "Tell me about a project"),
      {
        id: "q1",
        turnId: "t1",
        role: "assistant",
        kind: "question",
        text: "Which project?",
        status: "done",
        question: {
          options: ["Portfolio", "Tooling"],
          selected: "Tooling",
          answered: true,
        },
      },
    ];

    expect(migrateStoredMessages(messages)).toEqual(messages);
  });

  it("preserves a card answered in the visitor's own words", () => {
    const messages: UiMessage[] = [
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
    ];

    expect(migrateStoredMessages(messages)).toEqual(messages);
  });

  it("preserves a stored tool label", () => {
    const messages: UiMessage[] = [
      userMessage("t1", "Q"),
      {
        id: "tool-1",
        turnId: "t1",
        role: "assistant",
        kind: "tool",
        text: "",
        status: "done",
        toolName: "notify_owner",
        toolCallId: "call_1",
        toolLabel: "Passing along your note",
      },
    ];

    expect(migrateStoredMessages(messages)).toEqual(messages);
  });
});

describe("active conversation storage", () => {
  it("round-trips a version 2 transcript", () => {
    const stored: StoredConversation = {
      version: 2,
      id: "conv-1",
      title: "Question?",
      sessionId: "7c9e6679-742f-40de-944b-e07fc1f90ae7",
      messages: [
        welcomeMessage(),
        userMessage("t1", "Question?"),
        textPart("t1", "m1", "Answer.", true),
      ],
    };

    saveActive(stored);

    expect(loadActive()).toEqual(stored);
  });

  it("adopts a legacy active payload and migrates its messages", () => {
    localStorage.setItem(
      "conversation",
      JSON.stringify({
        messages: [
          { id: "u1", role: "user", text: "Q", status: "done" },
          { id: "a1", role: "assistant", text: "A", status: "done" },
        ],
      }),
    );

    const loaded = loadActive();

    expect(loaded?.version).toBe(2);
    expect(loaded?.title).toBe("Previous conversation");
    expect(loaded?.messages.map((message) => message.kind)).toEqual([
      "user",
      "text",
    ]);
  });
});
