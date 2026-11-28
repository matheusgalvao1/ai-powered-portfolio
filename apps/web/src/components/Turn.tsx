import type { PresentedTurn } from "../lib/presentation.js";
import { ActivityRow, AssistantMessage, Message } from "./Message.js";

export function Turn({
  turn,
  hasOrb,
  isCompact,
}: {
  turn: PresentedTurn;
  hasOrb: boolean;
  isCompact: boolean;
}) {
  const lastBlockIndex = turn.blocks.length - 1;

  return (
    <div className="turn" data-turn-status={turn.status}>
      {turn.user ? <Message message={turn.user} /> : null}
      {turn.blocks.length === 0 && hasOrb && turn.status === "streaming" ? (
        <AssistantMessage
          text=""
          status="pending"
          final={false}
          hasOrb
          isCompact={isCompact}
        />
      ) : null}
      {turn.blocks.map((block, index) => {
        const blockHasOrb = hasOrb && index === lastBlockIndex;

        switch (block.kind) {
          case "text":
            return (
              <AssistantMessage
                key={block.id}
                text={block.text}
                status={block.streaming ? "streaming" : "done"}
                final={block.final}
                hasOrb={blockHasOrb}
                isCompact={isCompact}
              />
            );
          case "activity":
            return (
              <ActivityRow
                key={block.id}
                activity={block.activity}
                label={block.label}
                active={block.active}
                hasOrb={blockHasOrb}
                isCompact={isCompact}
              />
            );
          case "error":
            return (
              <div className="message error" key={block.id}>
                {block.text}
              </div>
            );
          case "interrupted":
            return (
              <div className="message interrupted" key={block.id}>
                <span className="message-interrupted-label">Interrupted</span>
              </div>
            );
        }
      })}
    </div>
  );
}
