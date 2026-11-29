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
  createListProjectsTool,
  createToolRegistry,
  type PortfolioProject,
} from "@portfolio/tools";
import { contactConfig } from "@portfolio/config";
import type { ConversationMessage } from "@portfolio/shared";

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
};

export type PortfolioAgent = {
  supportsPdfInput: boolean;
  run(
    message: string,
    context: { summary: string | null; messages: ConversationMessage[] },
    attachments: UserAttachment[],
    emit: EmitFn,
    signal?: AbortSignal,
  ): Promise<AgentState>;
};

export function createPortfolioAgent(options: PortfolioAgentOptions): PortfolioAgent {
  const registry = createToolRegistry([
    createGetContactInformationTool(contactConfig),
    createAskUserTool(),
    ...(options.projects ? [createListProjectsTool(options.projects)] : []),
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

  return {
    supportsPdfInput: options.supportsNativePdf,
    run(message, context, attachments, emit, signal) {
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
