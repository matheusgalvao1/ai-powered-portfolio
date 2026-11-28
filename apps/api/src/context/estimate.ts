// Cheap, provider-independent estimate used only to size the model-facing
// window. Real billing still comes from the provider's reported usage.
const CHARS_PER_TOKEN = 3.5;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN) + 4;
}

export function summaryTokens(summary: string | null): number {
  return summary ? estimateTokens(summary) : 0;
}
