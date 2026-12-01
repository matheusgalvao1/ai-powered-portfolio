import { randomUUID } from "node:crypto";
import type {
  ConversationMessage,
  StoredToolCall,
  TurnRecord,
} from "@portfolio/shared";
import type {
  AgentLoopDeps,
  AgentMessage,
  AgentQuestion,
  AgentState,
  EmitFn,
  StepFn,
  ToolUseRequest,
  UserAttachment,
  UserContentPart,
} from "./types.js";

const EMPTY_RESPONSE_NUDGE =
  "System note: your previous response was empty. Respond to the user's request now by " +
  "writing your complete answer as plain text, with no tool calls.";

// Images become image_url parts; text attachments are inlined into the text
// part; PDFs become native OpenRouter file parts. The chat service validates
// PDF pages and ensures the configured model supports native PDF input.
function createUserMessage(
  message: string,
  attachments: UserAttachment[],
): AgentMessage {
  if (attachments.length === 0) {
    return { role: "user", content: message };
  }

  const textParts: string[] = [message];
  for (const attachment of attachments) {
    if (attachment.mimeType.startsWith("text/")) {
      const text = Buffer.from(attachment.data, "base64").toString("utf8");
      textParts.push(
        `\n\n[Attached file: ${attachment.name}]\n<attached_file>\n${text}\n</attached_file>`,
      );
    } else if (attachment.mimeType.startsWith("image/")) {
      textParts.push(`\n\n[Attached image: ${attachment.name}]`);
    } else if (attachment.mimeType === "application/pdf") {
      textParts.push(`\n\n[Attached PDF: ${attachment.name}]`);
    } else {
      textParts.push(`\n\n[Attached document: ${attachment.name}]`);
    }
  }

  const parts: UserContentPart[] = [{ type: "text", text: textParts.join("") }];
  for (const attachment of attachments) {
    if (attachment.mimeType.startsWith("image/")) {
      const dataUrl = `data:${attachment.mimeType};base64,${attachment.data}`;
      parts.push({ type: "image_url", image_url: { url: dataUrl } });
    } else if (attachment.mimeType === "application/pdf") {
      const dataUrl = `data:application/pdf;base64,${attachment.data}`;
      parts.push({
        type: "file",
        file: { filename: attachment.name, file_data: dataUrl },
      });
    }
  }

  return { role: "user", content: parts };
}

// The store keeps one row per model response, plus one row per tool result.
// Rows written before tool calls were stored have no calls between them, and
// providers generally expect alternating roles, so adjacent assistant rows are
// merged back into one native message. A row that carries tool calls is never
// merged into: its results must follow it directly.
function conversationToMessages(
  conversation: ConversationMessage[],
): AgentMessage[] {
  const messages: AgentMessage[] = [];

  for (const entry of conversation) {
    if (entry.role === "tool") {
      messages.push({
        role: "tool",
        tool_call_id: entry.toolCallId,
        name: entry.name,
        content: entry.content,
      });
      continue;
    }

    if (entry.role === "user") {
      messages.push({ role: "user", content: entry.content });
      continue;
    }

    const toolCalls = (entry.toolCalls ?? []).map((call) => ({
      id: call.id,
      type: "function" as const,
      function: { name: call.name, arguments: call.arguments },
    }));
    const last = messages[messages.length - 1];

    if (last?.role === "assistant" && last.tool_calls === undefined) {
      last.content = [last.content, entry.content]
        .filter((part) => part.length > 0)
        .join("\n\n");
      if (toolCalls.length > 0) {
        last.tool_calls = toolCalls;
      }
    } else {
      messages.push({
        role: "assistant",
        content: entry.content,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
    }
  }

  return messages;
}

const SUMMARY_TAG_PATTERN = /<\/?earlier_conversation_summary>/gi;

// The summary is derived from visitor text, so its own tags must never be
// able to close the block early. Strip them wherever the summary is handled.
export function stripSummaryTags(text: string): string {
  return text.replace(SUMMARY_TAG_PATTERN, "");
}

function summaryBlock(summary: string): string {
  return `<earlier_conversation_summary>\n${stripSummaryTags(summary).trim()}\n</earlier_conversation_summary>`;
}

// Put the summary at the top of the first user message of the final list.
// When the list starts with an assistant row (a window that dropped its
// question), the block gets its own user message instead of being attached to
// an assistant turn.
function withSummaryBlock(
  messages: AgentMessage[],
  summary: string | null,
): AgentMessage[] {
  if (!summary || summary.trim().length === 0) {
    return messages;
  }

  const block = summaryBlock(summary);
  const first = messages[0];

  if (first === undefined || first.role !== "user") {
    return [{ role: "user", content: block }, ...messages];
  }

  if (typeof first.content === "string") {
    return [
      { role: "user", content: `${block}\n\n${first.content}` },
      ...messages.slice(1),
    ];
  }

  const parts = first.content.map((part) => ({ ...part })) as UserContentPart[];
  const textIndex = parts.findIndex((part) => part.type === "text");
  if (textIndex === -1) {
    parts.unshift({ type: "text", text: block });
  } else {
    const textPart = parts[textIndex] as { type: "text"; text: string };
    parts[textIndex] = {
      type: "text",
      text: `${block}\n\n${textPart.text}`,
    };
  }

  return [{ role: "user", content: parts }, ...messages.slice(1)];
}

// `message` is null when the visitor answered a question by picking an option:
// the history then already ends with that answer as a tool result, and there
// is no new user message to add.
export function createInitialState(
  message: string | null,
  conversation: ConversationMessage[],
  attachments: UserAttachment[] = [],
  summary: string | null = null,
): AgentState {
  const messages = [
    ...conversationToMessages(conversation),
    ...(message === null ? [] : [createUserMessage(message, attachments)]),
  ];

  return {
    status: "running",
    steps: 0,
    toolCallsUsed: 0,
    messages: withSummaryBlock(messages, summary),
    assistantMessages: [],
    answer: "",
    truncated: false,
    usage: { inputTokens: 0, outputTokens: 0 },
  };
}

// Classic ReAct loop over the native message array: a response with tool
// calls is executed and the results appended; a response with none IS the
// final answer — the streamed text is what gets delivered (stop reason
// "length" marks it truncated). State in, state out, bounded by
// maxIterations, which is what makes it unit-testable without mocking HTTP.
export async function runAgentLoop(
  initial: AgentState,
  deps: AgentLoopDeps,
  emit: EmitFn,
): Promise<AgentState> {
  const state: AgentState = {
    ...initial,
    messages: [...initial.messages],
    assistantMessages: [...initial.assistantMessages],
  };
  let retriedEmpty = false;

  while (state.status === "running" && state.steps < deps.maxIterations) {
    state.steps += 1;

    let messageId: string | undefined;
    let stepText = "";

    const response = await deps.step({
      messages: state.messages,
      signal: deps.signal,
      onToken: (value) => {
        messageId ??= randomUUID();
        stepText += value;
        emit({ type: "token", value, messageId });
      },
      onThinking: (status) => emit({ type: "thinking", status }),
    });

    // Every step bills tokens, including ones that end in tool calls or the
    // empty-response retry, so accumulate before anything else branches.
    if (response.usage) {
      state.usage.inputTokens += response.usage.inputTokens;
      state.usage.outputTokens += response.usage.outputTokens;
    }

    const stopReason = response.stopReason ?? "unknown";
    const blocked = stopReason === "content_filter" || stopReason === "refusal";
    const malformedTools =
      stopReason === "tool_calls" && response.toolUses.length === 0;
    const truncatedTools =
      response.toolUses.length > 0 && stopReason === "max_tokens";
    const final =
      !blocked &&
      !malformedTools &&
      !truncatedTools &&
      response.toolUses.length === 0 &&
      stepText.trim().length > 0;

    if (messageId) {
      emit({
        type: "message_end",
        messageId,
        final,
        ...(final && stopReason === "max_tokens" ? { truncated: true } : {}),
      });
      if (stepText.trim().length > 0 && !blocked && !malformedTools && !truncatedTools) {
        state.assistantMessages.push({
          id: messageId,
          content: stepText,
          final,
        });
      }
    }

    // A provider-side block or refusal is never a usable answer, even when it
    // arrives with text.
    if (blocked) {
      console.warn(
        `[agent] response blocked (stopReason=${stopReason}) at step ${state.steps}`,
      );
      state.status = "failed";
      return state;
    }

    // Some routes report a tool request but the stream contains no parseable
    // calls. Treating the text as final would silently drop the action.
    if (malformedTools) {
      console.warn(
        `[agent] tool_calls stop reason without parsed calls at step ${state.steps}`,
      );
      state.status = "failed";
      return state;
    }

    // Truncated tool arguments are incomplete by definition; executing them
    // would run a tool with invented input.
    if (truncatedTools) {
      console.warn(`[agent] tool call truncated at max_tokens at step ${state.steps}`);
      state.status = "failed";
      return state;
    }

    if (response.toolUses.length === 0) {
      if (response.text.trim().length === 0) {
        // An empty response streams nothing the user could keep. Retry once
        // with a nudge instead of ending the turn on silence; two empty
        // responses in a row fail the turn through the max_steps path.
        if (retriedEmpty) {
          console.warn(`[agent] empty response after retry at step ${state.steps}`);
          state.status = "max_steps";
          return state;
        }
        state.messages.push({ role: "system", content: EMPTY_RESPONSE_NUDGE });
        retriedEmpty = true;
        continue;
      }

      state.status = "complete";
      state.answer = response.text;
      if (response.stopReason === "max_tokens") {
        state.truncated = true;
        console.warn(`[agent] answer hit the max_tokens cap at step ${state.steps}`);
      }
      await deps.record?.([{ role: "assistant", content: response.text }]);
      return state;
    }

    state.messages.push({
      role: "assistant",
      content: response.text,
      tool_calls: response.toolUses.map((call) => ({
        id: call.toolUseId,
        type: "function" as const,
        function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
      })),
    });

    // What this step adds to the stored transcript: the assistant row with the
    // calls that got a result, then those results. Reported in one batch once
    // the step is whole, so a call is never stored without its result.
    const stepContent = response.text.trim().length > 0 ? response.text : "";
    const recordedCalls: StoredToolCall[] = [];
    const recordedResults: TurnRecord[] = [];
    const recordResult = (call: ToolUseRequest, content: string) => {
      recordedCalls.push({
        id: call.toolUseId,
        name: call.name,
        arguments: JSON.stringify(call.input ?? {}),
      });
      recordedResults.push({
        role: "tool",
        toolCallId: call.toolUseId,
        name: call.name,
        content,
      });
    };
    const recordStep = async () => {
      if (recordedCalls.length === 0 && stepContent.length === 0) {
        return;
      }
      await deps.record?.([
        {
          role: "assistant",
          content: stepContent,
          ...(recordedCalls.length > 0 ? { toolCalls: recordedCalls } : {}),
        },
        ...recordedResults,
      ]);
    };

    for (const call of response.toolUses) {
      if (state.toolCallsUsed >= deps.maxToolCalls) {
        const content =
          "Tool call budget for this request is exhausted. Write your complete answer now " +
          "as plain text, with no tool calls.";
        state.messages.push({
          role: "tool",
          tool_call_id: call.toolUseId,
          name: call.name,
          content,
        });
        recordResult(call, content);
        continue;
      }

      state.toolCallsUsed += 1;

      // A terminal tool ends the turn on success, so its lifecycle is not
      // shown as tool activity — the question card replaces it.
      const terminal = deps.tools.terminalOf(call.name);
      const uiLabel = deps.tools.labelOf(call.name);

      if (!terminal) {
        emit({
          type: "tool",
          name: call.name,
          status: "started",
          toolCallId: call.toolUseId,
          ...(uiLabel ? { label: uiLabel } : {}),
        });
      }

      const outcome = await deps.tools.execute(call.name, call.input);

      if (terminal === "question" && outcome.ok) {
        const asked = outcome.result as Omit<AgentQuestion, "toolCallId">;
        const question: AgentQuestion = {
          question: asked.question,
          options: asked.options,
          toolCallId: call.toolUseId,
        };
        state.status = "complete";
        state.answer = question.question;
        state.question = question;
        emit({
          type: "question",
          questionId: call.toolUseId,
          question: question.question,
          options: question.options,
        });
        // The question is recorded as an open call: it has no result until
        // the visitor replies. Calls after it in the same response never ran,
        // so they are left out; the ones before it keep their results.
        recordedCalls.push({
          id: call.toolUseId,
          name: call.name,
          arguments: JSON.stringify(call.input ?? {}),
        });
        await recordStep();
        return state;
      }

      const content = JSON.stringify(
        outcome.ok ? outcome.result : { error: outcome.error },
      );
      state.messages.push({
        role: "tool",
        tool_call_id: call.toolUseId,
        name: call.name,
        content,
      });
      recordResult(call, content);

      if (!terminal) {
        emit({
          type: "tool",
          name: call.name,
          status: "completed",
          toolCallId: call.toolUseId,
          ...(uiLabel ? { label: uiLabel } : {}),
        });
      }
    }

    await recordStep();
  }

  if (state.status === "running") {
    state.status = "max_steps";
  }
  return state;
}

function newToolCallId(): string {
  return `call_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

// Replaces the provider's tool call ids with our own. Stored calls and results
// are paired by id and replayed on every later request, so the id has to be
// unique within a conversation; providers do not promise that (some reuse
// `call_0` per response), and their id formats differ. Ids are opaque to the
// model, so only the pairing inside one request has to hold.
export function withOwnToolCallIds(
  step: StepFn,
  createId: () => string = newToolCallId,
): StepFn {
  return async (args) => {
    const result = await step(args);
    return {
      ...result,
      toolUses: result.toolUses.map((call) => ({
        ...call,
        toolUseId: createId(),
      })),
    };
  };
}
