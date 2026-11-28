import { ThinkingOrb } from "thinking-orbs";
import type { OrbSize } from "thinking-orbs";
import type { UiMessage } from "../lib/chatTurns.js";
import { MarkdownMessage } from "./MarkdownMessage.js";

function ActivityIndicator({
  state,
  size,
  showOrb,
}: {
  state: "connecting" | "solving";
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
  hasOrb,
  isCompact,
}: {
  text: string;
  status: UiMessage["status"];
  hasOrb: boolean;
  isCompact: boolean;
}) {
  const busy = status === "pending" || status === "streaming";

  return (
    <div className={`message assistant${hasOrb ? " last" : ""}`}>
      {hasOrb ? (
        <ActivityIndicator
          state={busy ? "solving" : "connecting"}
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
}: {
  label: string;
  active: boolean;
  hasOrb: boolean;
}) {
  return (
    <div
      className={`message-activity-row${active ? " active" : ""}${
        hasOrb ? " last" : ""
      }`}
      aria-label={`${label}, ${active ? "in progress" : "completed"}`}
    >
      <span
        className={`message-activity-dot${active ? " active" : ""}`}
        aria-hidden="true"
      />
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
