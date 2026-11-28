// Delivery settings for the request_urgent_contact tool. Both values are
// server-side secrets: only the API process reads them, they never enter a
// model request or prompt, and they are never returned to a visitor. Undefined
// by default so the tool is simply absent from the registry until both are
// configured — the same degrade-gracefully pattern as API_KEY.
export const telegramConfig = {
  botToken: process.env.TELEGRAM_BOT_TOKEN,
  chatId: process.env.TELEGRAM_CHAT_ID,
};
