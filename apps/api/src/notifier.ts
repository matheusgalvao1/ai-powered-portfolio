import { telegramConfig } from "@portfolio/config";
import type { UrgentContactNotifier } from "@portfolio/tools";

const TELEGRAM_API = "https://api.telegram.org";
const DELIVERY_TIMEOUT_MS = 5_000;

// Adapter between the channel-agnostic request_urgent_contact tool and the
// owner's private notification channel. The credential and destination live
// only in this closure: they are never part of the tool spec, a model message,
// or a result, and neither is written to logs or thrown to the registry.
export function createUrgentContactNotifier(
  config: { botToken?: string | undefined; chatId?: string | undefined } = telegramConfig,
  fetchImpl: typeof fetch = fetch,
): UrgentContactNotifier | undefined {
  const { botToken, chatId } = config;
  if (!botToken || !chatId) {
    return undefined;
  }

  return {
    async send(text) {
      const url = `${TELEGRAM_API}/bot${botToken}/sendMessage`;

      try {
        const response = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text,
            disable_web_page_preview: true,
          }),
          signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
        });

        if (!response.ok) {
          // The status alone is useful for operators. The response body and
          // request URL can carry the destination or credential, so neither is
          // logged.
          console.error(`[notify] provider rejected the message (status ${response.status})`);
          return false;
        }

        const body = (await response.json()) as { ok?: unknown };
        if (body.ok !== true) {
          console.error("[notify] provider did not confirm delivery");
          return false;
        }

        return true;
      } catch (error) {
        // Error messages from fetch can embed the request URL, which contains
        // the bot token. Only the error class is safe to log.
        const name = error instanceof Error ? error.name : "UnknownError";
        console.error(`[notify] delivery failed (${name})`);
        return false;
      }
    },
  };
}
