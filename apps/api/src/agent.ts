import {
  createInitialState,
  createOpenAICompatibleStep,
  runAgentLoop,
  withOwnToolCallIds,
  type AgentState,
  type EmitFn,
  type ModelProvider,
  type UserAttachment,
} from "@portfolio/agent";
import type { ConversationMessage, TurnRecord } from "@portfolio/shared";
import type { PortfolioToolset } from "./tools.js";

type PortfolioAgentOptions = {
  systemPrompt: string;
  provider: ModelProvider;
  apiKey: string;
  baseUrl?: string | undefined;
  modelId: string;
  supportsNativePdf: boolean;
  siteUrl?: string;
  siteName?: string;
  maxOutputTokens?: number;
  temperature?: number;
  maxIterations: number;
  maxToolCalls: number;
  // The deployment's tool roster (apps/api/src/tools.ts). The system prompt is
  // built from the same roster, so the model is never told about a tool that
  // was not registered.
  toolset: PortfolioToolset;
};

export type PortfolioAgentContext = {
  summary: string | null;
  messages: ConversationMessage[];
  // Turn-scoped values for tools that enforce per-conversation and per-client
  // limits. Neither reaches the model.
  sessionId: string;
  clientKey: string;
  // Receives each model step's transcript rows as soon as the step is whole,
  // so the chat service can store them while the turn is still running.
  record?: ((records: TurnRecord[]) => Promise<void>) | undefined;
};

export type PortfolioAgent = {
  supportsPdfInput: boolean;
  // `message` is null when the visitor's whole reply was picking an option of
  // a question; the history in `context` then ends with that answer.
  run(
    message: string | null,
    context: PortfolioAgentContext,
    attachments: UserAttachment[],
    emit: EmitFn,
    signal?: AbortSignal,
  ): Promise<AgentState>;
};

export function createPortfolioAgent(options: PortfolioAgentOptions): PortfolioAgent {
  return {
    supportsPdfInput: options.supportsNativePdf,
    run(message, context, attachments, emit, signal) {
      // Built per turn: turn-scoped tools capture this conversation's ids, so
      // two concurrent requests never share them.
      const registry = options.toolset.createRegistry({
        sessionId: context.sessionId,
        clientKey: context.clientKey,
      });

      // Tool call ids are stored and replayed, so they must be unique within
      // a conversation whatever the provider sends.
      const step = withOwnToolCallIds(
        createOpenAICompatibleStep({
          provider: options.provider,
          apiKey: options.apiKey,
          baseUrl: options.baseUrl,
          modelId: options.modelId,
          supportsNativePdf: options.supportsNativePdf,
          systemPrompt: options.systemPrompt,
          toolSpecs: registry.specs(),
          siteUrl: options.siteUrl,
          siteName: options.siteName,
          maxOutputTokens: options.maxOutputTokens,
          temperature: options.temperature,
        }),
      );

      return runAgentLoop(
        createInitialState(message, context.messages, attachments, context.summary),
        {
          step,
          tools: registry,
          maxIterations: options.maxIterations,
          maxToolCalls: options.maxToolCalls,
          signal,
          record: context.record,
        },
        emit,
      );
    },
  };
}
