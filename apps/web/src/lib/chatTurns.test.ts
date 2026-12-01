import { describe, expect, it } from "vitest";
import {
  answerPendingQuestions,
  appendToken,
  applyMessageEnd,
  applyQuestion,
  applyThinking,
  applyTool,
  applyVisitorReply,
  completeTurn,
  failTurn,
  groupTurns,
  interruptTurn,
  pendingAssistantMessage,
  readVisitorReply,
  selectQuestionOption,
  trimIncompleteTurn,
  welcomeMessage,
  welcomeQuestionMessage,
  type UiMessage,
} from "./chatTurns.js";

function userMessage(turnId: string, text = "Question?"): UiMessage {
  return {
    id: `${turnId}-user`,
    turnId,
    role: "user",
    kind: "user",
    text,
    status: "done",
  };
}

function textMessage(
  turnId: string,
  id: string,
  text: string,
  status: UiMessage["status"] = "streaming",
  final = false,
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

describe("appendToken", () => {
  it("assigns deltas to the correct assistant message", () => {
    let messages: UiMessage[] = [userMessage("t1")];
    messages = appendToken(messages, "t1", "m1", "Let me ");
    messages = appendToken(messages, "t1", "m1", "check.");
    messages = appendToken(messages, "t1", "m2", "Done.");

    expect(messages.map((message) => [message.id, message.text])).toEqual([
      ["t1-user", "Question?"],
      ["m1", "Let me check."],
      ["m2", "Done."],
    ]);
  });

  it("keeps the legacy merged behavior when the API omits ids", () => {
    let messages: UiMessage[] = [];
    messages = appendToken(messages, "t1", undefined, "Hello");
    messages = appendToken(messages, "t1", undefined, " world");

    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toBe("Hello world");
  });
});

describe("applyMessageEnd", () => {
  it("closes only the matching message and records finality", () => {
    const messages = [
      textMessage("t1", "m1", "Narration."),
      textMessage("t1", "m2", "Answer."),
    ];

    const next = applyMessageEnd(messages, "t1", {
      type: "message_end",
      messageId: "m2",
      final: true,
    });

    expect(next[0]).toMatchObject({ status: "streaming", final: false });
    expect(next[1]).toMatchObject({ status: "done", final: true });
  });
});

describe("activity parts", () => {
  it("opens and closes a thinking part in order", () => {
    let messages: UiMessage[] = [userMessage("t1")];
    messages = applyThinking(messages, "t1", "started");
    expect(messages[1]).toMatchObject({
      kind: "thinking",
      status: "streaming",
    });

    messages = applyThinking(messages, "t1", "stopped");
    expect(messages).toHaveLength(1);
  });

  it("coalesces repeated thinking toggles into one transient row", () => {
    let messages: UiMessage[] = [userMessage("t1")];
    for (let index = 0; index < 8; index += 1) {
      messages = applyThinking(messages, "t1", "started");
      expect(messages.filter((message) => message.kind === "thinking")).toHaveLength(
        1,
      );
      messages = applyThinking(messages, "t1", "stopped");
      expect(messages.filter((message) => message.kind === "thinking")).toHaveLength(
        0,
      );
    }
  });

  it("starts a new thinking row after a text part", () => {
    let messages: UiMessage[] = [userMessage("t1")];
    messages = applyThinking(messages, "t1", "started");
    messages = applyThinking(messages, "t1", "stopped");
    messages = appendToken(messages, "t1", "m1", "Narration.");
    messages = applyThinking(messages, "t1", "started");

    expect(messages.filter((message) => message.kind === "thinking")).toHaveLength(
      1,
    );
  });

  it("keeps the server-supplied tool label", () => {
    let messages = applyTool([userMessage("t1")], "t1", {
      type: "tool",
      name: "notify_owner",
      status: "started",
      toolCallId: "call_1",
      label: "Passing along your note",
    });
    messages = applyTool(messages, "t1", {
      type: "tool",
      name: "notify_owner",
      status: "completed",
      toolCallId: "call_1",
      label: "Passing along your note",
    });

    expect(messages.find((message) => message.kind === "tool")).toMatchObject({
      toolName: "notify_owner",
      toolLabel: "Passing along your note",
      status: "done",
    });
  });

  it("matches tool completion by call id, not just name", () => {
    let messages: UiMessage[] = [userMessage("t1")];
    messages = applyTool(messages, "t1", {
      type: "tool",
      name: "search_content",
      status: "started",
      toolCallId: "call_1",
    });
    messages = applyTool(messages, "t1", {
      type: "tool",
      name: "search_content",
      status: "started",
      toolCallId: "call_2",
    });
    messages = applyTool(messages, "t1", {
      type: "tool",
      name: "search_content",
      status: "completed",
      toolCallId: "call_1",
    });

    expect(messages.filter((message) => message.kind === "tool")).toMatchObject([
      { toolCallId: "call_1", status: "done" },
      { toolCallId: "call_2", status: "streaming" },
    ]);
  });
});

describe("turn termination", () => {
  it("drops whitespace-only text on completion", () => {
    const messages = [
      userMessage("t1"),
      textMessage("t1", "m1", "   "),
      textMessage("t1", "m2", "Answer."),
    ];

    const next = completeTurn(messages, "t1");

    expect(next.map((message) => message.text)).toEqual(["Question?", "Answer."]);
    expect(next.every((message) => message.status === "done")).toBe(true);
  });

  it("drops partial parts and records an error", () => {
    const messages = [
      userMessage("t1"),
      textMessage("t1", "m1", "Partial"),
    ];

    const next = failTurn(messages, "t1", "Something went wrong.");

    expect(next.map((message) => message.kind)).toEqual(["user", "error"]);
    expect(next[1]?.text).toBe("Something went wrong.");
  });

  it("drops partial parts and records an interruption", () => {
    const messages = [
      userMessage("t1"),
      textMessage("t1", "m1", "Partial"),
    ];

    const next = interruptTurn(messages, "t1");

    expect(next.map((message) => message.kind)).toEqual([
      "user",
      "interrupted",
    ]);
  });
});

describe("trimIncompleteTurn", () => {
  it("drops a trailing streaming turn but keeps completed turns", () => {
    const messages = [
      userMessage("t1"),
      textMessage("t1", "m1", "Done.", "done", true),
      userMessage("t2"),
      textMessage("t2", "m2", "Partial"),
    ];

    const next = trimIncompleteTurn(messages);

    expect(next.map((message) => message.turnId)).toEqual(["t1", "t1"]);
  });

  it("drops a trailing user-only turn left by a dead connection", () => {
    const next = trimIncompleteTurn([userMessage("t1"), userMessage("t2")]);

    expect(next.map((message) => message.turnId)).toEqual(["t1"]);
  });

  it("keeps the welcome message", () => {
    const welcome = welcomeMessage();
    const next = trimIncompleteTurn([welcome]);
    expect(next).toEqual([welcome]);
  });
});

describe("pendingAssistantMessage", () => {
  it("keeps the turn streaming before the first event arrives", () => {
    const messages = [
      userMessage("t1"),
      pendingAssistantMessage("t1"),
    ];

    expect(groupTurns(messages)[0]?.status).toBe("streaming");
  });

  it("is removed when the turn completes", () => {
    const messages = [
      userMessage("t1"),
      pendingAssistantMessage("t1"),
      textMessage("t1", "m1", "Answer.", "streaming", false),
    ];

    const next = completeTurn(messages, "t1");

    expect(next.some((message) => message.id.endsWith(":pending"))).toBe(false);
    expect(next.find((message) => message.text === "Answer.")).toMatchObject({
      final: true,
      status: "done",
    });
  });

  it("drops the turn on restore if it never finished", () => {
    const messages = [
      userMessage("t1"),
      pendingAssistantMessage("t1"),
    ];

    expect(trimIncompleteTurn(messages)).toEqual([]);
  });
});

describe("groupTurns", () => {
  it("groups parts by turn and preserves order", () => {
    const messages = [
      welcomeMessage(),
      userMessage("t1"),
      textMessage("t1", "m1", "Narration.", "done", false),
      {
        id: "tool-1",
        turnId: "t1",
        role: "assistant" as const,
        kind: "tool" as const,
        text: "",
        status: "done" as const,
        toolName: "search_content",
      },
      textMessage("t1", "m2", "Answer.", "done", true),
    ];

    const turns = groupTurns(messages);

    expect(turns.map((turn) => turn.id)).toEqual(["welcome", "t1"]);
    expect(turns[1]?.user?.kind).toBe("user");
    expect(turns[1]?.items.map((item) => item.kind)).toEqual([
      "text",
      "tool",
      "text",
    ]);
    expect(turns[1]?.status).toBe("done");
  });

  it("marks error and interrupted turns", () => {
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
    ]);
    expect(errorTurn[0]?.status).toBe("error");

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
    ]);
    expect(interruptedTurn[0]?.status).toBe("interrupted");
  });
});

describe("question cards", () => {
  it("builds a static starter question for the welcome turn", () => {
    const message = welcomeQuestionMessage();

    expect(message).toMatchObject({
      id: "welcome-question",
      turnId: "welcome",
      kind: "question",
      status: "done",
      animate: true,
    });
    expect(message.question?.options).toHaveLength(4);
  });

  const questionEvent = {
    type: "question" as const,
    questionId: "q1",
    question: "Which project?",
    options: ["Portfolio", "Tooling"],
  };

  it("adds the question at the end of the turn", () => {
    const messages = applyQuestion(
      [userMessage("t1"), pendingAssistantMessage("t1")],
      "t1",
      questionEvent,
    );

    expect(messages.at(-1)).toMatchObject({
      id: "q1",
      turnId: "t1",
      role: "assistant",
      kind: "question",
      text: "Which project?",
      status: "done",
      question: { options: ["Portfolio", "Tooling"] },
      animate: true,
    });
  });

  it("records a clicked option", () => {
    const messages = selectQuestionOption(
      applyQuestion([userMessage("t1")], "t1", questionEvent),
      "q1",
      "Tooling",
    );

    expect(messages[1]?.question).toEqual({
      options: ["Portfolio", "Tooling"],
      selected: "Tooling",
      answered: true,
    });
  });

  it("closes unanswered cards when the visitor types instead", () => {
    const messages = answerPendingQuestions(
      applyQuestion([userMessage("t1")], "t1", questionEvent),
    );

    expect(messages[1]?.question).toEqual({
      options: ["Portfolio", "Tooling"],
      answered: true,
      other: true,
    });
  });

  describe("reading a reply against the open card", () => {
    const asked = applyQuestion([userMessage("t1")], "t1", questionEvent);

    it("picks an option from its text or its letter and sends the option", () => {
      for (const text of ["Tooling", "tooling", "B", "b."]) {
        expect(readVisitorReply(asked, text, false)).toEqual({
          outgoing: "Tooling",
          picked: { messageId: "q1", option: "Tooling" },
        });
      }
    });

    it("sends anything else as typed, with nothing picked", () => {
      expect(readVisitorReply(asked, "Show me his CV", false)).toEqual({
        outgoing: "Show me his CV",
        picked: null,
      });
      // C is the Other row on a two-option card.
      expect(readVisitorReply(asked, "C", false).picked).toBeNull();
    });

    it("never picks an option for a reply with attachments", () => {
      expect(readVisitorReply(asked, "Tooling", true)).toEqual({
        outgoing: "Tooling",
        picked: null,
      });
    });

    it("picks nothing when no card is waiting", () => {
      expect(readVisitorReply([userMessage("t1")], "B", false).picked).toBeNull();
      expect(
        readVisitorReply(answerPendingQuestions(asked), "B", false).picked,
      ).toBeNull();
    });

    it("marks the picked option on its card", () => {
      const reply = readVisitorReply(asked, "b", false);

      expect(applyVisitorReply(asked, reply)[1]?.question).toEqual({
        options: ["Portfolio", "Tooling"],
        selected: "Tooling",
        answered: true,
      });
    });

    it("marks the Other row for a reply in the visitor's own words", () => {
      const reply = readVisitorReply(asked, "Show me his CV", false);

      expect(applyVisitorReply(asked, reply)[1]?.question).toEqual({
        options: ["Portfolio", "Tooling"],
        answered: true,
        other: true,
      });
    });
  });
});
