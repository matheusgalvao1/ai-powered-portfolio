import { createOpenAICompatibleStep } from "../packages/agent/src/openrouter.js";
import { modelConfig } from "../packages/config/src/model.js";
import type { ToolSpec } from "../packages/tools/src/types.js";

// A deliberately tiny schema so the check works across providers with
// different JSON Schema support.
const PROBE_TOOL: ToolSpec = {
  name: "check_model_probe",
  description: "Connectivity probe. Call it with { value: \"ok\" }.",
  inputJsonSchema: {
    type: "object",
    properties: {
      value: { type: "string" },
    },
    required: ["value"],
    additionalProperties: false,
  },
};

function report(label: string, value: string): void {
  console.log(`  ${label.padEnd(14)} ${value}`);
}

async function main(): Promise<void> {
  if (!modelConfig.apiKey.trim()) {
    console.error(
      "No model API key configured. Set MODEL_API_KEY or OPENROUTER_API_KEY in .env.",
    );
    process.exitCode = 1;
    return;
  }

  console.log("Model configuration:");
  report("provider", modelConfig.provider);
  report("model", modelConfig.modelId);
  report("base URL", modelConfig.baseUrl ?? "(default)");
  report("native PDF", String(modelConfig.supportsNativePdf));

  const step = createOpenAICompatibleStep({
    provider: modelConfig.provider,
    apiKey: modelConfig.apiKey,
    baseUrl: modelConfig.baseUrl,
    modelId: modelConfig.modelId,
    supportsNativePdf: modelConfig.supportsNativePdf,
    systemPrompt:
      "You are a connectivity probe. Follow the user's instructions exactly and concisely.",
    toolSpecs: [PROBE_TOOL],
    maxOutputTokens: modelConfig.maxOutputTokens,
    temperature: modelConfig.temperature,
    siteUrl: modelConfig.siteUrl,
    siteName: modelConfig.siteName,
  });

  console.log("\n1. Plain text");
  let text = "";
  const textResult = await step({
    messages: [{ role: "user", content: "Reply with exactly: MODEL OK" }],
    onToken: (value) => {
      text += value;
    },
    onThinking: () => {},
  });
  report("text", JSON.stringify(textResult.text));
  report("stop reason", textResult.stopReason ?? "unknown");
  report(
    "usage",
    `${textResult.usage?.inputTokens ?? 0} in / ${textResult.usage?.outputTokens ?? 0} out`,
  );
  const textOk = textResult.text.trim().length > 0;

  console.log("\n2. Tool call");
  const toolResult = await step({
    messages: [
      {
        role: "user",
        content:
          'Call the check_model_probe tool with value "ok". Do not answer in text.',
      },
    ],
    onToken: () => {},
    onThinking: () => {},
  });
  report("tool calls", String(toolResult.toolUses.length));
  for (const call of toolResult.toolUses) {
    report("tool", `${call.name} ${JSON.stringify(call.input)}`);
  }
  report("stop reason", toolResult.stopReason ?? "unknown");
  report("mixed text", JSON.stringify(toolResult.text));
  const toolOk =
    toolResult.toolUses.length > 0 &&
    toolResult.toolUses.some((call) => call.name === PROBE_TOOL.name);

  // Stored tool exchanges are replayed on every later request with ids this
  // app generates, not the provider's. The model must accept that history
  // and answer from the stored result.
  console.log("\n3. Replayed tool exchange");
  const replayId = "call_0123456789abcdef01234567";
  let replayOk = false;
  try {
    const replayResult = await step({
      messages: [
        {
          role: "user",
          content: 'Call the check_model_probe tool with value "ok".',
        },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: replayId,
              type: "function",
              function: {
                name: PROBE_TOOL.name,
                arguments: JSON.stringify({ value: "ok" }),
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: replayId,
          name: PROBE_TOOL.name,
          content: JSON.stringify({ secret: "PINEAPPLE-42" }),
        },
        { role: "assistant", content: "The probe returned a secret." },
        {
          role: "user",
          content:
            "What secret did the probe return? Reply with the secret only, without calling a tool.",
        },
      ],
      onToken: () => {},
      onThinking: () => {},
    });
    report("text", JSON.stringify(replayResult.text));
    report("stop reason", replayResult.stopReason ?? "unknown");
    replayOk = replayResult.text.includes("PINEAPPLE-42");
  } catch (error) {
    report("error", error instanceof Error ? error.message : String(error));
  }

  // A visitor who answers a question in their own words produces a tool
  // result followed directly by a user message. The model must accept that
  // order and answer the message.
  console.log("\n4. User message right after a tool result");
  let followUpOk = false;
  try {
    const followUpResult = await step({
      messages: [
        { role: "user", content: "Start the probe." },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: replayId,
              type: "function",
              function: {
                name: PROBE_TOOL.name,
                arguments: JSON.stringify({ value: "ok" }),
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: replayId,
          name: PROBE_TOOL.name,
          content: "The visitor answered in their own words in their next message.",
        },
        {
          role: "user",
          content: "Reply with exactly: FOLLOW-UP OK. Do not call a tool.",
        },
      ],
      onToken: () => {},
      onThinking: () => {},
    });
    report("text", JSON.stringify(followUpResult.text));
    report("stop reason", followUpResult.stopReason ?? "unknown");
    followUpOk = followUpResult.text.toUpperCase().includes("FOLLOW-UP OK");
  } catch (error) {
    report("error", error instanceof Error ? error.message : String(error));
  }

  console.log("\n5. PDF capability");
  report(
    "status",
    modelConfig.supportsNativePdf
      ? "enabled (not exercised by this script)"
      : "disabled",
  );

  if (!textOk || !toolOk || !replayOk || !followUpOk) {
    console.error(
      "\nModel check failed: plain text, tool calling, a replayed tool exchange or a user message after a tool result did not behave as expected.",
    );
    process.exitCode = 1;
  } else {
    console.log(
      "\nModel check passed: text, tool calling, replayed tool exchanges and a user message after a tool result all work.",
    );
  }
}

void main().catch((error: unknown) => {
  console.error("\nModel check failed:", error);
  process.exitCode = 1;
});
