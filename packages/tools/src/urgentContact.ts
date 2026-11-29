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

// One note per conversation is the primary abuse control. The shared cooldown
// stops a visitor from rotating sessions (or proxy IPs) to page the owner in a
// burst. Process-local, like the rate limiter: a restart clears the cooldown,
// and each API instance would enforce its own.
export type UrgentContactState = {
  notifiedSessions: Set<string>;
  lastNotifiedAt: number;
};

export function createUrgentContactState(): UrgentContactState {
  return { notifiedSessions: new Set(), lastNotifiedAt: 0 };
}

const NOTE_MAX_LENGTH = 800;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;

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

// What the model gets back. Failure reasons are safe to describe to the
// visitor: already_sent means this conversation used its one note, cooldown
// means the shared window is still open, failed means the channel rejected it.
export type UrgentContactResult =
  | { notified: true }
  | {
      notified: false;
      reason: "already_sent" | "cooldown" | "failed";
      retryAfterSeconds?: number;
    };

export function createRequestUrgentContactTool({
  notifier,
  state,
  sessionId,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  now = Date.now,
}: {
  notifier: UrgentContactNotifier;
  state: UrgentContactState;
  sessionId: string;
  cooldownMs?: number;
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

      // Already delivered once for this conversation. Nothing new happens, and
      // the model gets a result it can report without inventing a failure.
      if (state.notifiedSessions.has(sessionId)) {
        console.info("[notify] suppressed (already sent for this conversation)");
        return { notified: false, reason: "already_sent" };
      }

      const nowMs = now();
      const elapsedMs = nowMs - state.lastNotifiedAt;
      if (elapsedMs < cooldownMs) {
        console.info("[notify] suppressed (global cooldown)");
        return {
          notified: false,
          reason: "cooldown",
          retryAfterSeconds: Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000)),
        };
      }

      // Reserve the conversation and the shared cooldown before the network
      // call. The check and the reservation run without yielding, so a second
      // turn cannot slip through between them.
      state.notifiedSessions.add(sessionId);
      state.lastNotifiedAt = nowMs;

      const delivered = await notifier.send(buildVisitorNote(note));
      if (!delivered) {
        // A failed delivery still counts against the cooldown so a model retry
        // cannot hammer the provider, but the conversation may try again later.
        state.notifiedSessions.delete(sessionId);
        return { notified: false, reason: "failed" };
      }

      return { notified: true };
    },
  };
}
