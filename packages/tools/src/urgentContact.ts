import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolModule } from "./types.js";

// Deliberately channel-agnostic: the tool knows only that a private notifier
// exists, never how or where the owner is reached. The model sees this
// description and schema, so neither may name the delivery channel or accept a
// destination as input — the visitor cannot redirect the note, and the model
// cannot describe the channel to the visitor.
export type UrgentContactNotifier = {
  // Resolves true only when the note was delivered. The notifier owns failure
  // handling: it must never throw, and its errors/logs must never carry the
  // destination, a credential, or a provider URL.
  send: (text: string) => Promise<boolean>;
};

type ChatUsage = {
  total: number;
  // Only reservations still inside the rate window are kept. The id lets a
  // failed delivery roll back exactly its own reservation.
  sentAt: Array<{ at: number; id: number }>;
};

// Process-local, like the rate limiter: a restart clears the counters, and
// each API instance would enforce its own. There is deliberately no global
// limit; the bounds are per conversation and per client IP.
export type UrgentContactState = {
  chats: Map<string, ChatUsage>;
  ipTotals: Map<string, number>;
  nextReservationId: number;
};

export function createUrgentContactState(): UrgentContactState {
  return { chats: new Map(), ipTotals: new Map(), nextReservationId: 0 };
}

const NOTE_MAX_LENGTH = 800;
const CHAT_NOTE_LIMIT = 10;
const CHAT_RATE_LIMIT = 3;
const CHAT_RATE_WINDOW_MS = 10 * 60 * 1000;
const IP_NOTE_LIMIT = 30;

const inputSchema = z.object({
  note: z
    .string()
    .trim()
    .min(1)
    .max(NOTE_MAX_LENGTH)
    .describe(
      "The note for the owner, in the visitor's own words. Do not add a greeting, commentary, or details the visitor did not say.",
    ),
});

// Newlines collapse so a note cannot reshape the delivered message into
// something that reads like instructions from the owner.
export function buildVisitorNote(note: string): string {
  const singleLine = note.replace(/\s+/g, " ").trim();
  return [
    "A visitor to your portfolio site asked me to pass along this note:",
    "",
    `"${singleLine}"`,
    "",
    "They're hoping you'll get back to them soon.",
  ].join("\n");
}

// What the model gets back. Reasons are safe to describe to the visitor;
// retryAfterSeconds is a rough guide for the conversation rate limit.
export type UrgentContactResult =
  | { notified: true }
  | {
      notified: false;
      reason: "chat_limit" | "chat_rate_limited" | "ip_limit" | "failed";
      retryAfterSeconds?: number;
    };

const definition: ToolDefinition = {
  name: "request_urgent_contact",
  description:
    "Pass along a short note from the visitor to the site owner when the visitor " +
    "wants a prompt reply. Call this only after the visitor explicitly confirms " +
    "that they want the note delivered now, and only when they have said what to " +
    "pass along — ask them for the note first if it is missing. Use the visitor's " +
    "own words.",
  uiLabel: "Passing along your note",
  // Where the model sends the visitor when delivery is unavailable depends on
  // whether a public contact tool exists at all.
  guidance: (available) => {
    const fallback = available.has("get_contact_information")
      ? "point them to Matheus's public contact details"
      : "say you cannot share another way to reach him";

    return (
      "### request_urgent_contact\n\n" +
      [
        "- When a visitor asks to reach Matheus urgently, first decide whether their message already contains a note worth sending: something specific Matheus could act on, such as who they are, the role or topic, and what they want. If it only says they need to reach him, ask one short plain-text question for the missing detail — \"What would you like me to pass along to Matheus?\" — and end your turn. Do not use ask_user for an open-ended message; it is for choosing between options. If their message is already a clear note, do not ask for it again.",
        "- Once the note is clear, use ask_user to confirm before notifying: ask \"Ready for me to pass your note along to Matheus?\" with options \"Yes, pass it along\" and \"No, not now\". Only after an explicit yes in the visitor's latest message, call request_urgent_contact with the note in the visitor's own words — no greeting or commentary from you, no details they did not say. If they have already explicitly confirmed, call it directly. Never call it because you judged a message urgent, and do not call it more than once for the same note.",
        "- After a notification attempt, report the result precisely:",
        "  - `notified: true`: say the note was passed along.",
        "  - `reason: \"chat_limit\"`: this conversation has reached its limit for notes; do not offer to send more.",
        "  - `reason: \"chat_rate_limited\"`: too many notes in a short time; ask them to try again in a few minutes. Treat `retryAfterSeconds` as a rough guide; never promise an exact time or mention a limit, window, or channel.",
        `  - \`reason: "ip_limit"\`: this network has reached its limit for notes; ${fallback}.`,
        `  - \`reason: "failed"\`: say it could not be sent; ${fallback}.`,
        "  Never describe, guess, or repeat how Matheus is contacted, where the note is delivered, or any delivery details.",
        "",
      ].join("\n") +
      "\n"
    );
  },
  order: 60,
  inputSchema,
};

export function createUrgentContactModule({
  notifier,
  state,
  now = Date.now,
}: {
  notifier: UrgentContactNotifier;
  state: UrgentContactState;
  now?: () => number;
}): ToolModule {
  return {
    definition,
    // The tool is built per turn because the conversation and client it
    // enforces its limits against change with every request.
    create: ({ sessionId, clientKey }: ToolContext) => ({
      ...definition,
      async execute(rawInput) {
        const { note } = inputSchema.parse(rawInput);
        const nowMs = now();

        const usage = state.chats.get(sessionId) ?? { total: 0, sentAt: [] };
        if (usage.total >= CHAT_NOTE_LIMIT) {
          console.info("[notify] suppressed (conversation limit)");
          return { notified: false, reason: "chat_limit" };
        }

        const recent = usage.sentAt.filter(
          (entry) => nowMs - entry.at < CHAT_RATE_WINDOW_MS,
        );
        if (recent.length >= CHAT_RATE_LIMIT) {
          const thirdMostRecent = recent[recent.length - CHAT_RATE_LIMIT]!;
          const retryMs = CHAT_RATE_WINDOW_MS - (nowMs - thirdMostRecent.at);
          console.info("[notify] suppressed (conversation rate limit)");
          return {
            notified: false,
            reason: "chat_rate_limited",
            retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)),
          };
        }

        const ipTotal = state.ipTotals.get(clientKey) ?? 0;
        if (ipTotal >= IP_NOTE_LIMIT) {
          console.info("[notify] suppressed (client limit)");
          return { notified: false, reason: "ip_limit" };
        }

        // Reserve the conversation, the rate slot, and the client total before
        // the network call. The checks and the reservation run without yielding,
        // so a second turn cannot slip through between them.
        const reservationId = state.nextReservationId++;
        usage.total += 1;
        usage.sentAt = [...recent, { at: nowMs, id: reservationId }];
        state.chats.set(sessionId, usage);
        state.ipTotals.set(clientKey, ipTotal + 1);

        const delivered = await notifier.send(buildVisitorNote(note));
        if (!delivered) {
          // A failed delivery does not consume the conversation's limits; roll
          // back this reservation so the visitor can retry.
          usage.total -= 1;
          usage.sentAt = usage.sentAt.filter(
            (entry) => entry.id !== reservationId,
          );
          state.chats.set(sessionId, usage);
          state.ipTotals.set(
            clientKey,
            Math.max(0, (state.ipTotals.get(clientKey) ?? 1) - 1),
          );
          return { notified: false, reason: "failed" };
        }

        return { notified: true };
      },
    }),
  };
}
