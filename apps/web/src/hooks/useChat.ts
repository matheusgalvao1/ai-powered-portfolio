import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatAttachment } from "@portfolio/shared";
import {
  ChatRequestSchema,
  ChatStreamEventSchema,
  parseSseFrames,
} from "@portfolio/shared";
import { API_BASE_URL, API_KEY } from "../lib/apiConfig.js";
import {
  appendToken,
  applyMessageEnd,
  applyQuestion,
  applyThinking,
  applyTool,
  applyVisitorReply,
  completeTurn,
  failTurn,
  interruptTurn,
  pendingAssistantMessage,
  readVisitorReply,
  trimIncompleteTurn,
  welcomeMessage,
  welcomeQuestionMessage,
  type UiMessage,
} from "../lib/chatTurns.js";
import {
  clearActive,
  loadActive,
  loadConversation,
  loadIndex,
  removeConversation,
  saveActive,
  upsertIndex,
  type ConversationSummary,
} from "../lib/conversationStore.js";
import {
  revealedCharacterCount,
  TYPEWRITER_CHARACTER_DELAY_MS,
} from "../lib/typewriter.js";

const UNAVAILABLE_MESSAGE =
  "The chatbot is temporarily unavailable. Please try again.";

// Text is revealed from a buffer on animation frames, separate from the SSE
// reader, so the network is never paced by the screen. Four milliseconds per
// character keeps the previous typewriter feel without letting a hidden,
// timer-throttled tab fall behind.
const REVEAL_MS_PER_CHARACTER = 4;

// A frame delayed by a stall reveals at most this much extra, so a slow frame
// cannot dump a large burst on screen.
const MAX_FRAME_CATCH_UP_MS = 100;

// One queued stream operation. Text waits for its reveal budget; everything
// else applies in arrival order, so the timeline never reorders.
type PendingStreamOp =
  | { kind: "text"; messageId?: string; value: string }
  | { kind: "apply"; apply: (messages: UiMessage[]) => UiMessage[] };

const WELCOME_MESSAGE =
  "Hi! I'm Matheus's portfolio assistant. Ask me about his experience, " +
  "skills, projects, or how to get in touch — I'll answer from his " +
  "knowledge base, not guesses.";

function titleFromMessage(text: string): string {
  return text.length > 48 ? `${text.slice(0, 48).trimEnd()}…` : text;
}

export function useChat() {
  const [restored] = useState(loadActive);
  const [messages, setMessages] = useState<UiMessage[]>(() =>
    restored ? restored.messages : [welcomeMessage()],
  );
  // The latest messages, readable from callbacks without re-creating them.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const [welcomeVersion, setWelcomeVersion] = useState(restored ? 1 : 0);
  const [isSending, setIsSending] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  // Covers the whole turn, including the reveal tail after the network ends,
  // so conversations cannot be switched out from under pending text.
  const busyRef = useRef(false);
  // Stops a turn that is still being revealed: discards the buffered tail and
  // leaves the same interrupted marker as stopping mid-stream.
  const stopRenderRef = useRef<(() => void) | null>(null);
  const [activeMeta, setActiveMeta] = useState<{ id: string; title: string } | null>(
    () => (restored ? { id: restored.id, title: restored.title } : null),
  );
  const activeMetaRef = useRef<{ id: string; title: string } | null>(activeMeta);
  const [conversations, setConversations] = useState<ConversationSummary[]>(loadIndex);
  // The session lives server-side: this id is the only handle the client
  // keeps. It is generated here when a conversation is born and sent with
  // every message — the server owns the transcript and the model's context.
  const sessionIdRef = useRef<string | undefined>(restored?.sessionId);

  useEffect(() => {
    const welcomeIsAlreadyTyped = messages.some(
      (message) =>
        message.id === "welcome" &&
        message.text === WELCOME_MESSAGE &&
        message.status === "done",
    );
    if (welcomeIsAlreadyTyped) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = performance.now();

    const reveal = () => {
      const revealed = revealedCharacterCount(
        performance.now() - startedAt,
        WELCOME_MESSAGE.length,
      );
      const complete = revealed >= WELCOME_MESSAGE.length;

      setMessages((prev) => {
        const next: UiMessage[] = prev.map(
          (message): UiMessage =>
            message.id === "welcome"
              ? {
                  ...message,
                  text: WELCOME_MESSAGE.slice(0, revealed),
                  status: complete ? "done" : "streaming",
                }
              : message,
        );

        // Show the starter options only after the greeting has finished
        // typing, and never once a conversation has actually started.
        if (
          complete &&
          activeMetaRef.current === null &&
          !next.some(
            (message) =>
              message.turnId === "welcome" && message.kind === "question",
          )
        ) {
          next.push(welcomeQuestionMessage());
        }

        return next;
      });

      if (!complete) {
        timer = setTimeout(reveal, TYPEWRITER_CHARACTER_DELAY_MS);
      }
    };

    timer = setTimeout(reveal, TYPEWRITER_CHARACTER_DELAY_MS);
    return () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [welcomeVersion]);

  useEffect(() => {
    const meta = activeMetaRef.current;
    if (!meta) {
      return;
    }

    try {
      saveActive({
        version: 2,
        id: meta.id,
        title: meta.title,
        sessionId: sessionIdRef.current,
        messages: trimIncompleteTurn(messages).map((message) =>
          message.attachments
            ? {
                ...message,
                attachments: message.attachments.map(({ id, name, mimeType }) => ({
                  id,
                  name,
                  mimeType,
                })),
              }
            : message,
        ),
      });
    } catch (error) {
      console.error(error);
    }
  }, [messages]);

  const sendMessage = useCallback(
    async (raw: string, attachments: ChatAttachment[] = []) => {
      if (busyRef.current) {
        return;
      }

      const text = raw.trim();
      if (!text) {
        return;
      }

      // With a question card waiting, the reply is its answer. Picking an
      // option (a click, its text or its letter) marks the card and sends the
      // option; the card is then the record of the answer, so no bubble is
      // added. Anything else closes the card and is an ordinary message.
      const reply = readVisitorReply(
        messagesRef.current,
        text,
        attachments.length > 0,
      );
      const outgoing = reply.outgoing;

      // A conversation is born on the first thing the visitor sends; that
      // becomes its title in the sidebar index and a fresh session id is
      // minted for the server-side transcript.
      let meta = activeMetaRef.current;
      if (!meta) {
        meta = { id: crypto.randomUUID(), title: titleFromMessage(outgoing) };
        sessionIdRef.current = crypto.randomUUID();
        activeMetaRef.current = meta;
        setActiveMeta(meta);
      }
      setConversations(upsertIndex(meta));

      const turnId = crypto.randomUUID();
      const userMessage: UiMessage = {
        id: crypto.randomUUID(),
        turnId,
        role: "user",
        kind: "user",
        text,
        status: "done",
        attachments: attachments.map(({ id, name, mimeType, data }) => ({
          id,
          name,
          mimeType,
          dataUrl: `data:${mimeType};base64,${data}`,
        })),
      };

      setMessages((prev) => [
        ...applyVisitorReply(prev, reply),
        ...(reply.picked ? [] : [userMessage]),
        pendingAssistantMessage(turnId),
      ]);
      setIsSending(true);
      busyRef.current = true;

      let completed = false;
      let failed = false;
      let cancelled = false;
      let ended = false;
      let finalized = false;

      // Text is buffered here and revealed on animation frames instead of in
      // the SSE read loop. The reader drains at network speed (a hidden tab
      // never falls behind), while the screen updates at a readable pace.
      // Non-text events are queued too, which keeps the timeline order exact
      // and lets a terminal event wait for the text before it.
      const pending: PendingStreamOp[] = [];
      let budget = 0;
      let frame: number | null = null;
      let lastFrameAt = 0;

      function applyOp(op: PendingStreamOp) {
        setMessages((prev) =>
          op.kind === "text"
            ? appendToken(prev, turnId, op.messageId, op.value)
            : op.apply(prev),
        );
      }

      function release() {
        if (finalized) {
          return;
        }
        finalized = true;
        if (frame !== null) {
          cancelAnimationFrame(frame);
          frame = null;
        }
        document.removeEventListener("visibilitychange", handleVisibility);
        stopRenderRef.current = null;
        busyRef.current = false;
        setIsSending(false);
      }

      // Returning to a hidden tab: apply everything received while away in one
      // go, so the response is already complete instead of replaying.
      function drain() {
        while (pending.length > 0) {
          applyOp(pending.shift()!);
        }
        budget = 0;
        if (ended) {
          release();
        }
      }

      function handleVisibility() {
        if (!document.hidden) {
          drain();
        }
      }

      function schedule() {
        if (frame !== null || document.hidden) {
          return;
        }
        lastFrameAt = performance.now();
        frame = requestAnimationFrame(pump);
      }

      function pump(now: number) {
        frame = null;
        if (document.hidden) {
          return;
        }

        const elapsed = Math.min(now - lastFrameAt, MAX_FRAME_CATCH_UP_MS);
        lastFrameAt = now;
        budget += elapsed / REVEAL_MS_PER_CHARACTER;

        while (pending.length > 0) {
          const head = pending[0]!;
          if (head.kind === "apply") {
            pending.shift();
            applyOp(head);
            continue;
          }

          const take = Math.min(Math.floor(budget), head.value.length);
          if (take <= 0) {
            break;
          }

          applyOp({
            kind: "text",
            messageId: head.messageId,
            value: head.value.slice(0, take),
          });
          budget -= take;
          head.value = head.value.slice(take);

          if (head.value.length > 0) {
            break;
          }
          pending.shift();
        }

        if (pending.length > 0) {
          schedule();
        } else if (ended) {
          release();
        }
      }

      function pushText(messageId: string | undefined, value: string) {
        const tail = pending.at(-1);
        if (tail && tail.kind === "text" && tail.messageId === messageId) {
          tail.value += value;
        } else {
          pending.push({ kind: "text", messageId, value });
        }
        schedule();
      }

      function enqueue(op: PendingStreamOp) {
        pending.push(op);
        schedule();
      }

      function discard() {
        pending.length = 0;
        budget = 0;
        if (frame !== null) {
          cancelAnimationFrame(frame);
          frame = null;
        }
        release();
      }

      stopRenderRef.current = () => {
        if (finalized) {
          return;
        }
        discard();
        setMessages((prev) => interruptTurn(prev, turnId));
      };
      document.addEventListener("visibilitychange", handleVisibility);

      const abortController = new AbortController();
      abortControllerRef.current = abortController;

      try {
        // Legacy restores may predate session ids (client-owned-history era);
        // mint one so the server-side session starts clean.
        if (!sessionIdRef.current) {
          sessionIdRef.current = crypto.randomUUID();
        }

        const body = ChatRequestSchema.parse({
          message: outgoing,
          sessionId: sessionIdRef.current,
          attachments,
        });

        const response = await fetch(`${API_BASE_URL}/chat`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(API_KEY ? { "X-Api-Key": API_KEY } : {}),
          },
          body: JSON.stringify(body),
          signal: abortController.signal,
        });

        if (!response.ok || !response.body) {
          throw new Error(`Request failed with status ${response.status}`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          const { events, remainder } = parseSseFrames(buffer);
          buffer = remainder;

          for (const rawEvent of events) {
            const result = ChatStreamEventSchema.safeParse(rawEvent);
            if (!result.success) {
              continue;
            }

            const event = result.data;
            switch (event.type) {
              case "start":
                sessionIdRef.current = event.sessionId;
                break;
              case "token":
                // Queue only: the reader must never wait on the screen.
                pushText(event.messageId, event.value);
                break;
              case "message_end":
                enqueue({
                  kind: "apply",
                  apply: (prev) => applyMessageEnd(prev, turnId, event),
                });
                break;
              case "thinking":
                enqueue({
                  kind: "apply",
                  apply: (prev) => applyThinking(prev, turnId, event.status),
                });
                break;
              case "question":
                enqueue({
                  kind: "apply",
                  apply: (prev) => applyQuestion(prev, turnId, event),
                });
                break;
              case "tool":
                enqueue({
                  kind: "apply",
                  apply: (prev) => applyTool(prev, turnId, event),
                });
                break;
              case "complete":
                completed = true;
                enqueue({
                  kind: "apply",
                  apply: (prev) => completeTurn(prev, turnId),
                });
                break;
              case "error":
                failed = true;
                enqueue({
                  kind: "apply",
                  apply: (prev) => failTurn(prev, turnId, event.message),
                });
                break;
            }
          }
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          cancelled = true;
        } else {
          console.error(error);
          failed = true;
          enqueue({
            kind: "apply",
            apply: (prev) => failTurn(prev, turnId, UNAVAILABLE_MESSAGE),
          });
        }
      } finally {
        abortControllerRef.current = null;
        ended = true;

        if (cancelled) {
          if (!finalized) {
            // The user stopped the turn: the partial answer is discarded and
            // replaced by an "Interrupted" divider. The server records the
            // question plus a stopped marker in the session transcript, so the
            // model knows the turn was cut off on purpose.
            discard();
            setMessages((prev) => interruptTurn(prev, turnId));
          }
        } else if (!completed && !failed) {
          // The stream ended without a terminal event (network drop, proxy
          // timeout). Do not leave a partial answer looking like a result.
          enqueue({
            kind: "apply",
            apply: (prev) => failTurn(prev, turnId, UNAVAILABLE_MESSAGE),
          });
        }

        if (pending.length === 0) {
          release();
        }
      }
    },
    [],
  );

  // Sending an option's text picks it: sendMessage reads it against the open
  // card exactly as it would a typed reply. Only the open card is clickable,
  // so the card's id is not needed to find it.
  const answerQuestion = useCallback(
    (_messageId: string, option: string) => {
      void sendMessage(option);
    },
    [sendMessage],
  );

  const stop = useCallback(() => {
    abortControllerRef.current?.abort();
    // The network may already be finished while the answer is still being
    // revealed; stopping then discards the buffered tail the same way.
    stopRenderRef.current?.();
  }, []);

  const resetConversation = useCallback(() => {
    if (busyRef.current) {
      return;
    }

    setMessages([welcomeMessage()]);
    setWelcomeVersion((version) => version + 1);
    activeMetaRef.current = null;
    setActiveMeta(null);
    // A new session id is minted on the next message — the previous
    // conversation stays in the index and on the server.
    sessionIdRef.current = undefined;
    clearActive();
  }, []);

  const switchConversation = useCallback((id: string) => {
    // Never switch away from a turn that is still streaming or revealing.
    if (busyRef.current) {
      return;
    }

    const stored = loadConversation(id);
    if (!stored) {
      return;
    }

    const meta = { id: stored.id, title: stored.title };
    activeMetaRef.current = meta;
    setActiveMeta(meta);
    sessionIdRef.current = stored.sessionId;
    setMessages(trimIncompleteTurn(stored.messages));
    setWelcomeVersion((version) => version + 1);
  }, []);

  const deleteConversation = useCallback(
    (id: string) => {
      // Never delete under a turn that is still streaming or revealing.
      if (busyRef.current) {
        return;
      }

      const wasActive = activeMetaRef.current?.id === id;
      setConversations(removeConversation(id));
      if (wasActive) {
        resetConversation();
      }
    },
    [resetConversation],
  );

  return {
    messages,
    sendMessage,
    answerQuestion,
    isSending,
    stop,
    resetConversation,
    conversations,
    activeConversationId: activeMeta?.id ?? null,
    switchConversation,
    deleteConversation,
  };
}
