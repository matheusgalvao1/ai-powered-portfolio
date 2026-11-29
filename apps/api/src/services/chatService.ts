import { randomUUID } from "node:crypto";
import type { ChatAttachment, ChatStreamEvent } from "@portfolio/shared";
import { ChatErrorCode } from "@portfolio/shared";
import { contextConfig } from "@portfolio/config";
import type { PortfolioAgent } from "../agent.js";
import type { SessionStore } from "../sessionStore.js";
import type { BudgetLedger } from "../budget.js";
import type { UserAttachment } from "@portfolio/agent";
import { buildWindow } from "../context/window.js";
import { PdfAttachmentError, validatePdfAttachments } from "./pdfAttachments.js";

export type ChatService = {
  streamChat(
    input: {
      message: string;
      clientKey: string;
      sessionId: string;
      attachments?: ChatAttachment[];
      signal?: AbortSignal;
    },
    emit: (event: ChatStreamEvent) => void,
  ): Promise<{ turnStored: boolean }>;
};

function toUserAttachments(attachments: ChatAttachment[] | undefined): UserAttachment[] {
  return (attachments ?? []).map(({ name, mimeType, data }) => ({ name, mimeType, data }));
}

const BUDGET_EXHAUSTED_MESSAGE =
  "I've reached my daily usage limit, so I can't respond right now. Please come back tomorrow.";

// Markers stored instead of a real answer so the model sees why a turn has
// no reply, mirroring what the client-side transcript used to record.
const INTERRUPTED_MARKER = "[The user stopped this response before it was finished.]";
const FAILED_MARKER = "[The assistant failed to complete this response.]";

export function createChatService({
  agent,
  store,
  ledger,
}: {
  agent: PortfolioAgent;
  store: SessionStore;
  ledger: BudgetLedger;
}): ChatService {
  return {
    // The session lives server-side: history is loaded from the store and
    // every turn is appended to it. The client only ever sends a sessionId.
    async streamChat({ message, clientKey, sessionId, attachments, signal }, emit) {
      const requestId = randomUUID();
      let userMessageStored = false;

      try {
        if (!(await ledger.hasHeadroom(clientKey))) {
          emit({
            type: "error",
            code: ChatErrorCode.BUDGET_EXHAUSTED,
            message: BUDGET_EXHAUSTED_MESSAGE,
          });
          return { turnStored: false };
        }

        const hasPdf = attachments?.some(
          (attachment) => attachment.mimeType === "application/pdf",
        );
        if (hasPdf && !agent.supportsPdfInput) {
          emit({
            type: "error",
            code: ChatErrorCode.VALIDATION_ERROR,
            message: "PDF attachments are not enabled for the configured model.",
          });
          return { turnStored: false };
        }

        try {
          await validatePdfAttachments(attachments, signal);
        } catch (error) {
          if (error instanceof PdfAttachmentError) {
            emit({ type: "error", code: error.code, message: error.message });
            return { turnStored: false };
          }
          throw error;
        }

        emit({ type: "start", requestId, sessionId });
        const context = await store.loadModelContext(sessionId);
        const window = buildWindow(
          context.rows,
          context.summary,
          contextConfig.historyHardCapTokens,
        );
        if (window.trimmedTurns > 0) {
          console.warn(
            `[chat] context_capped requestId=${requestId} ` +
              `trimmedTurns=${window.trimmedTurns} rows=${window.messages.length} ` +
              `historyTokens=${window.estimatedTokens}`,
          );
        }

        // Save the question before generating so even an abort/error turn
        // leaves the transcript (and the model's next-turn view) consistent.
        const attachmentNote =
          attachments && attachments.length > 0
            ? `\n\n[Attached files: ${attachments
                .map((attachment) => `${attachment.name} (${attachment.mimeType})`)
                .join(", ")}]`
            : "";
        await store.appendMessage(sessionId, "user", message + attachmentNote);
        userMessageStored = true;

        const result = await agent.run(
          message,
          {
            summary: context.summary,
            messages: window.messages,
            sessionId,
            clientKey,
          },
          toUserAttachments(attachments),
          emit,
          signal,
        );

        // Metadata only: this is what the history budgets get tuned from.
        console.log(
          `[chat] context requestId=${requestId} ` +
            `historyTokens=${window.estimatedTokens} summaryTokens=${window.summaryTokens} ` +
            `rows=${window.messages.length} trimmedTurns=${window.trimmedTurns} ` +
            `steps=${result.steps} inputTokens=${result.usage?.inputTokens ?? 0} ` +
            `outputTokens=${result.usage?.outputTokens ?? 0}`,
        );

        // Tokens were billed whether the turn completed, hit the iteration
        // cap, or got truncated — record before any status branch.
        if (result.usage) {
          await ledger.record(clientKey, sessionId, result.usage);
        }

        if (result.status !== "complete") {
          // Iteration cap or a rejected response: a safe fallback error, never
          // a half answer presented as final (PRD 9.10).
          console.error(
            `[chat] agent did not complete (status=${result.status}, requestId=${requestId})`,
          );
          await store.appendMessage(sessionId, "assistant", FAILED_MARKER);
          emit({
            type: "error",
            code: ChatErrorCode.INTERNAL_ERROR,
            message: "I could not finish processing that question. Please try again.",
          });
          return { turnStored: true };
        }

        const assistantParts = result.assistantMessages.filter(
          (part) => part.content.trim().length > 0,
        );
        if (assistantParts.length > 0) {
          for (const part of assistantParts) {
            await store.appendMessage(sessionId, "assistant", part.content);
          }
        } else if (!result.question) {
          // Defensive fallback for agents that only report `answer`.
          await store.appendMessage(sessionId, "assistant", result.answer);
        }
        // A clarifying question is the assistant's last message of the turn.
        // Persisting it keeps the next turn's history honest: the visitor's
        // choice arrives as a user message right after the question.
        if (result.question) {
          await store.appendMessage(sessionId, "assistant", result.question.question);
        }
        emit({ type: "complete" });
        return { turnStored: true };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          // The client cancelled the turn (stop button or navigation). Keep
          // the transcript marker only if the question was already stored;
          // cancellation during PDF preflight leaves no partial turn behind.
          console.warn(`[chat] request ${requestId} aborted; generation cancelled`);
          if (userMessageStored) {
            await store.appendMessage(sessionId, "assistant", INTERRUPTED_MARKER);
          }
          return { turnStored: userMessageStored };
        }
        console.error(error);
        emit({
          type: "error",
          code: ChatErrorCode.MODEL_ERROR,
          message: "Something went wrong. Please try again.",
        });
        return { turnStored: userMessageStored };
      }
    },
  };
}
