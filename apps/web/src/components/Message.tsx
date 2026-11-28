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
  if (status === "pending") {
    return "solving";
  }
  // The client does not learn whether a text was the final answer until the
  // model call ends, so streaming text is provisionally treated as the answer
  // and keeps the calmer connecting motion.
  if (status === "streaming" || final) {
    return "connecting";
  }
  return "solving";
}

function ActivityIndicator({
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
  isCompact,
}: {
  text: string;
  status: UiMessage["status"];
  final: boolean;
  hasOrb: boolean;
  isCompact: boolean;
}) {
  return (
    <div className={`message assistant${hasOrb ? " last" : ""}`}>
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

export function ActivityRow({
  label,
  active,
  hasOrb,
  isCompact,
}: {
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
      ) : active ? (
        <span className="message-activity-dot active" aria-hidden="true" />
      ) : (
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
      )}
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
