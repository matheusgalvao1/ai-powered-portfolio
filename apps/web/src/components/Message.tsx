import { ThinkingOrb } from "thinking-orbs";
import type { OrbSize, OrbState } from "thinking-orbs";
import type { UiMessage } from "../lib/chatTurns.js";
import { MarkdownMessage } from "./MarkdownMessage.js";

// One shape, different motion: the orb stays at the same size and position
// while these states communicate what the assistant is doing.
export function assistantOrbState(
  status: UiMessage["status"],
  final: boolean,
): OrbState {
  // No model/tool event has arrived yet, so the turn is still idle.
  if (status === "pending") {
    return "connecting";
  }
  // The client does not learn whether a text was the final answer until the
  // model call ends, so streaming text is provisionally treated as the answer
  // and keeps the calmer connecting motion.
  if (status === "streaming" || final) {
    return "connecting";
  }
  return "solving";
}

export function ActivityIndicator({
  state,
  size,
  showOrb,
}: {
  state: OrbState;
  size: OrbSize;
  showOrb: boolean;
}) {
  return (
    <span className="message-activity">
      {showOrb ? (
        <ThinkingOrb state={state} size={size} aria-label={state} />
      ) : null}
    </span>
  );
}

export function AssistantMessage({
  text,
  status,
  final,
  hasOrb,
  reserveOrbSpace = true,
  isCompact,
}: {
  text: string;
  status: UiMessage["status"];
  final: boolean;
  hasOrb: boolean;
  // Reserves the orb's height under the text so the next block starts below
  // it. A question card is the exception: the orb sits in the gutter beside
  // the card, and the card should follow the words it belongs to.
  reserveOrbSpace?: boolean;
  isCompact: boolean;
}) {
  return (
    <div
      className={`message assistant${hasOrb ? " last" : ""}${
        hasOrb && !reserveOrbSpace ? " compact" : ""
      }`}
    >
      {hasOrb ? (
        <ActivityIndicator
          state={assistantOrbState(status, final)}
          size={64}
          showOrb={!isCompact}
        />
      ) : null}
      <div className="message-content">
        {text ? <MarkdownMessage text={text} /> : null}
      </div>
    </div>
  );
}

function CheckIcon() {
  return (
    <svg
      className="message-activity-check"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="m3.5 8.5 3 3 6-7"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ToolIcon() {
  return (
    <svg
      className="message-activity-tool"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M10.6 2.4a3.1 3.1 0 0 0-3.9 3.9l-4.1 4.1a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l4.1-4.1a3.1 3.1 0 0 0 3.9-3.9l-2 2-1.6-1.6 2-2Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ActivityRow({
  activity,
  label,
  active,
  hasOrb,
  isCompact,
}: {
  activity: "thinking" | "tool";
  label: string;
  active: boolean;
  hasOrb: boolean;
  isCompact: boolean;
}) {
  const showOrb = hasOrb && !isCompact;

  return (
    <div
      className={`message-activity-row${active ? " active" : ""}${
        hasOrb ? " last" : ""
      }${showOrb ? " with-orb" : ""}`}
      aria-label={`${label}, ${active ? "in progress" : "completed"}`}
    >
      {showOrb ? (
        <span className="message-activity" aria-hidden="true">
          <ThinkingOrb
            state={active ? "solving" : "connecting"}
            size={64}
            aria-label={label}
          />
        </span>
      ) : null}
      {activity === "tool" ? (
        active ? (
          <ToolIcon />
        ) : (
          <CheckIcon />
        )
      ) : null}
      <span className="message-activity-label">{label}</span>
    </div>
  );
}

export function Message({ message }: { message: UiMessage }) {
  if (message.kind === "interrupted") {
    return (
      <div className="message interrupted">
        <span className="message-interrupted-label">Interrupted</span>
      </div>
    );
  }

  if (message.kind === "error") {
    return <div className="message error">{message.text}</div>;
  }

  return (
    <div className={`message ${message.role}`}>
      {message.attachments && message.attachments.length > 0 ? (
        <div className="message-attachments">
          {message.attachments.map((attachment) =>
            attachment.dataUrl && attachment.mimeType.startsWith("image/") ? (
              <img
                key={attachment.id}
                className="message-attachment-image"
                src={attachment.dataUrl}
                alt={attachment.name}
              />
            ) : (
              <span key={attachment.id} className="message-attachment-chip">
                {attachment.name}
              </span>
            ),
          )}
        </div>
      ) : null}
      {message.text}
    </div>
  );
}
