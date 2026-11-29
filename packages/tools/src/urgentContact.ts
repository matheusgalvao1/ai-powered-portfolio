import { z } from "zod";
import type { RegisteredTool } from "./types.js";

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

export function createRequestUrgentContactTool({
  notifier,
  state,
  sessionId,
  clientKey,
  now = Date.now,
}: {
  notifier: UrgentContactNotifier;
  state: UrgentContactState;
  sessionId: string;
  clientKey: string;
  now?: () => number;
}): RegisteredTool {
  return {
    name: "request_urgent_contact",
    description:
      "Pass along a short note from the visitor to the site owner when the visitor " +
      "wants a prompt reply. Call this only after the visitor explicitly confirms " +
      "that they want the note delivered now, and only when they have said what to " +
      "pass along — ask them for the note first if it is missing. Use the visitor's " +
      "own words.",
    uiLabel: "Passing along your note",
    inputSchema,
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
        usage.sentAt = usage.sentAt.filter((entry) => entry.id !== reservationId);
        state.chats.set(sessionId, usage);
        state.ipTotals.set(
          clientKey,
          Math.max(0, (state.ipTotals.get(clientKey) ?? 1) - 1),
        );
        return { notified: false, reason: "failed" };
      }

      return { notified: true };
    },
  };
}
