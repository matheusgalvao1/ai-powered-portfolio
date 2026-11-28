// The model endpoint is OpenAI-compatible. OpenRouter is the default, but the
// same adapter can point at any provider that speaks the same wire format.
// MODEL_API_KEY and MODEL_BASE_URL fall back to the historical OPENROUTER_*
// names so existing deployments keep working unchanged.
const modelId =
  process.env.OPENROUTER_MODEL_ID ?? "deepseek/deepseek-v4-flash-0731";

const provider =
  process.env.MODEL_PROVIDER === "openai-compatible"
    ? "openai-compatible"
    : "openrouter";

export const modelConfig = {
  provider,
  apiKey: process.env.MODEL_API_KEY ?? process.env.OPENROUTER_API_KEY ?? "",
  baseUrl: process.env.MODEL_BASE_URL,
  modelId,
  siteUrl: process.env.OPENROUTER_SITE_URL,
  siteName: process.env.OPENROUTER_SITE_NAME ?? "Matheus's Portfolio Assistant",
  maxOutputTokens: process.env.MAX_OUTPUT_TOKENS
    ? Number(process.env.MAX_OUTPUT_TOKENS)
    : 4_096,
  temperature: process.env.MODEL_TEMPERATURE
    ? Number(process.env.MODEL_TEMPERATURE)
    : 0.3,
  // Capabilities are explicit rather than inferred from a model ID. The
  // default preserves the current GPT Luna-only behavior until an operator
  // opts another model in with MODEL_SUPPORTS_PDF=true.
  supportsNativePdf: process.env.MODEL_SUPPORTS_PDF
    ? process.env.MODEL_SUPPORTS_PDF === "true"
    : modelId === "~openai/gpt-luna-latest",
} as const;
