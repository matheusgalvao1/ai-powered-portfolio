import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatAttachment } from "@portfolio/shared";
import {
  ChatRequestSchema,
  ChatStreamEventSchema,
  parseSseFrames,
} from "@portfolio/shared";
import { API_BASE_URL, API_KEY } from "../lib/apiConfig.js";
import {
  applyMessageEnd,
  applyThinking,
  applyTool,
  appendToken,
  completeTurn,
  failTurn,
  interruptTurn,
  pendingAssistantMessage,
  trimIncompleteTurn,
  welcomeMessage,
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
  const [welcomeVersion, setWelcomeVersion] = useState(restored ? 1 : 0);
  const [isSending, setIsSending] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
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

      setMessages((prev) =>
        prev.map((message) =>
          message.id === "welcome"
            ? {
                ...message,
                text: WELCOME_MESSAGE.slice(0, revealed),
                status: complete ? "done" : "streaming",
              }
            : message,
        ),
      );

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
      const text = raw.trim();
      if (!text) {
        return;
      }

      // A conversation is born on its first user message; that message
      // becomes its title in the sidebar index and a fresh session id is
      // minted for the server-side transcript.
      let meta = activeMetaRef.current;
      if (!meta) {
        meta = { id: crypto.randomUUID(), title: titleFromMessage(text) };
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
        ...prev,
        userMessage,
        pendingAssistantMessage(turnId),
      ]);
      setIsSending(true);

      let completed = false;
      let failed = false;
      let cancelled = false;
      const abortController = new AbortController();
      abortControllerRef.current = abortController;

      try {
        // Legacy restores may predate session ids (client-owned-history era);
        // mint one so the server-side session starts clean.
        if (!sessionIdRef.current) {
          sessionIdRef.current = crypto.randomUUID();
        }

        const body = ChatRequestSchema.parse({
          message: text,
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
                // Apply the delta whole: the read loop must never wait on a
                // render timer, or a hidden (timer-throttled) tab falls
                // behind the server and replays the backlog on return.
                setMessages((prev) =>
                  appendToken(prev, turnId, event.messageId, event.value),
                );
                break;
              case "message_end":
                setMessages((prev) => applyMessageEnd(prev, turnId, event));
                break;
              case "thinking":
                setMessages((prev) => applyThinking(prev, turnId, event.status));
                break;
              case "tool":
                setMessages((prev) => applyTool(prev, turnId, event));
                break;
              case "complete":
                setMessages((prev) => completeTurn(prev, turnId));
                completed = true;
                break;
              case "error":
                setMessages((prev) => failTurn(prev, turnId, event.message));
                failed = true;
                break;
            }
          }
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          cancelled = true;
        } else {
          console.error(error);
          setMessages((prev) => failTurn(prev, turnId, UNAVAILABLE_MESSAGE));
          failed = true;
        }
      } finally {
        abortControllerRef.current = null;

        if (cancelled) {
          // The user stopped the turn: the partial answer is discarded and
          // replaced by an "Interrupted" divider. The server records the
          // question plus a stopped marker in the session transcript, so the
          // model knows the turn was cut off on purpose.
          setMessages((prev) => interruptTurn(prev, turnId));
        } else if (!completed && !failed) {
          // The stream ended without a terminal event (network drop, proxy
          // timeout). Do not leave a partial answer looking like a result.
          setMessages((prev) => failTurn(prev, turnId, UNAVAILABLE_MESSAGE));
        }

        setIsSending(false);
      }
    },
    [],
  );

  const stop = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  const resetConversation = useCallback(() => {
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
    // Never switch away from a turn that is still streaming.
    if (abortControllerRef.current) {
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
      // Never delete under a turn that is still streaming.
      if (abortControllerRef.current) {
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
    isSending,
    stop,
    resetConversation,
    conversations,
    activeConversationId: activeMeta?.id ?? null,
    switchConversation,
    deleteConversation,
  };
}
