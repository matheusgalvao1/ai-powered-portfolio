import { randomUUID } from "node:crypto";
import type {
  ChatAttachment,
  ChatStreamEvent,
  TurnRecord,
} from "@portfolio/shared";
import { ChatErrorCode } from "@portfolio/shared";
import { contextConfig } from "@portfolio/config";
import type { PortfolioAgent } from "../agent.js";
import {
  DuplicateToolResultError,
  type ModelContext,
  type NewMessage,
  type SessionStore,
} from "../sessionStore.js";
import type { BudgetLedger } from "../budget.js";
import type { UserAttachment } from "@portfolio/agent";
import {
  findOpenQuestion,
  readVisitorInput,
  type VisitorInput,
} from "../context/question.js";
import { asContextRows, type ContextRow } from "../context/turns.js";
import { isNewConversation, welcomeOpening } from "../context/welcome.js";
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
  opening = welcomeOpening,
}: {
  agent: PortfolioAgent;
  store: SessionStore;
  ledger: BudgetLedger;
  // What a new conversation starts with before the visitor's first reply.
  // The default is the greeting and starter question the client shows.
  opening?: () => NewMessage[];
}): ChatService {
  return {
    // The session lives server-side: history is loaded from the store and
    // every turn is appended to it. The client only ever sends a sessionId.
    async streamChat({ message, clientKey, sessionId, attachments, signal }, emit) {
      const requestId = randomUUID();
      // True once this request's input (the visitor's message, or their
      // answer to a question) is in the transcript.
      let inputStored = false;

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
        const attachmentNote =
          attachments && attachments.length > 0
            ? `\n\n[Attached files: ${attachments
                .map((attachment) => `${attachment.name} (${attachment.mimeType})`)
                .join(", ")}]`
            : "";

        // Store the input before generating, so even an aborted or failed
        // turn leaves the transcript (and the model's next view) consistent.
        // The history decides what the input is: with a question waiting, the
        // reply is its answer. If another request answered that question in
        // the meantime the write is refused; read the history again, where
        // the question is now closed, and store a plain message.
        //
        // A conversation with nothing stored yet first gets the opening the
        // visitor saw on screen, so their first reply is read as the answer
        // to the starter question. The opening and the reply are one write.
        let context: ModelContext;
        let history: ContextRow[];
        let input: VisitorInput;
        for (let attempt = 0; ; attempt += 1) {
          context = await store.loadModelContext(sessionId);
          const openingRows = isNewConversation(context) ? opening() : [];
          history = [
            ...context.rows,
            ...asContextRows(openingRows, context.rows.at(-1)?.seq ?? 0),
          ];
          input = readVisitorInput({
            open: findOpenQuestion(history),
            message,
            storedMessage: message + attachmentNote,
            hasAttachments: (attachments?.length ?? 0) > 0,
          });
          try {
            await store.appendMessages(sessionId, [
              ...openingRows,
              ...input.rows,
            ]);
            break;
          } catch (error) {
            if (error instanceof DuplicateToolResultError && attempt === 0) {
              continue;
            }
            throw error;
          }
        }
        inputStored = true;

        // The answer to a question is part of the history the model reads;
        // the visitor's message, if any, is added by the agent with its
        // attachments.
        const window = buildWindow(
          input.answer
            ? [
                ...history,
                ...asContextRows([input.answer], history.at(-1)?.seq ?? 0),
              ]
            : history,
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
        if (window.repairedRows > 0) {
          // Metadata only. The stored history held tool calls and results that
          // did not pair up; they were left out of this request.
          console.warn(
            `[chat] context_repaired requestId=${requestId} ` +
              `sessionId=${sessionId} removed=${window.repairedRows}`,
          );
        }

        // Each model step is stored as soon as it is whole: the assistant row
        // together with its tool results, then the final answer. A turn that
        // is stopped or fails later keeps what already happened, including a
        // tool that had a side effect.
        let recordedRows = 0;
        const record = async (records: TurnRecord[]) => {
          await store.appendMessages(sessionId, records);
          recordedRows += records.length;
        };

        const result = await agent.run(
          input.message,
          {
            summary: context.summary,
            messages: window.messages,
            sessionId,
            clientKey,
            record,
          },
          toUserAttachments(attachments),
          emit,
          signal,
        );

        // Metadata only: this is what the history budgets get tuned from.
        console.log(
          `[chat] context requestId=${requestId} input=${input.kind} ` +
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

        if (
          recordedRows === 0 &&
          !result.question &&
          result.answer.trim().length > 0
        ) {
          // Defensive: an agent that reported an answer without recording it.
          await store.appendMessage(sessionId, "assistant", result.answer);
        }
        emit({ type: "complete" });
        return { turnStored: true };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          // The client cancelled the turn (stop button or navigation). Keep
          // the transcript marker only if the input was already stored;
          // cancellation during PDF preflight leaves no partial turn behind.
          console.warn(`[chat] request ${requestId} aborted; generation cancelled`);
          if (inputStored) {
            await store.appendMessage(sessionId, "assistant", INTERRUPTED_MARKER);
          }
          return { turnStored: inputStored };
        }
        console.error(error);
        emit({
          type: "error",
          code: ChatErrorCode.MODEL_ERROR,
          message: "Something went wrong. Please try again.",
        });
        return { turnStored: inputStored };
      }
    },
  };
}
