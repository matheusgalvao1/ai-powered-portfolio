import {
  createInitialState,
  createOpenAICompatibleStep,
  runAgentLoop,
  type AgentState,
  type EmitFn,
  type ModelProvider,
  type UserAttachment,
} from "@portfolio/agent";
import {
  createAskUserTool,
  createGetContactInformationTool,
  createGetLearningPathDetailsTool,
  createListLearningPathsTool,
  createListProjectsTool,
  createRequestUrgentContactTool,
  createToolRegistry,
  createUrgentContactState,
  type LearningPath,
  type PortfolioProject,
} from "@portfolio/tools";
import { contactConfig, hasContactInformation } from "@portfolio/config";
import type { ConversationMessage } from "@portfolio/shared";
import { createUrgentContactNotifier } from "./notifier.js";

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
  // Undefined when knowledge/portfolio.json is absent or invalid; the tool is
  // then left out of the registry entirely rather than answering empty.
  projects?: PortfolioProject[] | undefined;
  // Same rule for content/learning-paths.json.
  learningPaths?: LearningPath[] | undefined;
};

export type PortfolioAgentContext = {
  summary: string | null;
  messages: ConversationMessage[];
  // The urgent-contact tool is scoped to one conversation and one client so
  // it can enforce its per-chat and per-IP limits. Neither value reaches the
  // model.
  sessionId: string;
  clientKey: string;
};

export type PortfolioAgent = {
  supportsPdfInput: boolean;
  run(
    message: string,
    context: PortfolioAgentContext,
    attachments: UserAttachment[],
    emit: EmitFn,
    signal?: AbortSignal,
  ): Promise<AgentState>;
};

export function createPortfolioAgent(options: PortfolioAgentOptions): PortfolioAgent {
  const baseTools = [
    ...(hasContactInformation(contactConfig)
      ? [createGetContactInformationTool(contactConfig)]
      : []),
    createAskUserTool(),
    ...(options.projects ? [createListProjectsTool(options.projects)] : []),
    ...(options.learningPaths
      ? [
          createListLearningPathsTool(options.learningPaths),
          createGetLearningPathDetailsTool(options.learningPaths),
        ]
      : []),
  ];

  // Undefined when the notification channel is unconfigured: the tool is then
  // absent from the registry, so the model never learns it exists.
  const notifier = createUrgentContactNotifier();
  // Shared across requests so the cross-conversation cooldown holds; the
  // per-conversation flag is applied when the tool is built below.
  const urgentContactState = createUrgentContactState();

  return {
    supportsPdfInput: options.supportsNativePdf,
    run(message, context, attachments, emit, signal) {
      // The urgent-contact tool is built per turn because it is scoped to one
      // conversation. Its description and input schema stay channel-agnostic:
      // the destination and credential live only inside the notifier, never in
      // the model's tool list, context, or result.
      const registry = createToolRegistry([
        ...baseTools,
        ...(notifier
          ? [
              createRequestUrgentContactTool({
                notifier,
                state: urgentContactState,
                sessionId: context.sessionId,
                clientKey: context.clientKey,
              }),
            ]
          : []),
      ]);

      const step = createOpenAICompatibleStep({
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
      });

      return runAgentLoop(
        createInitialState(message, context.messages, attachments, context.summary),
        {
          step,
          tools: registry,
          maxIterations: options.maxIterations,
          maxToolCalls: options.maxToolCalls,
          signal,
        },
        emit,
      );
    },
  };
}
