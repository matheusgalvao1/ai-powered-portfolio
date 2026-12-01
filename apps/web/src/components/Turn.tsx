import type { PresentedTurn } from "../lib/presentation.js";
import { ActivityRow, AssistantMessage, Message } from "./Message.js";
import { QuestionCard } from "./QuestionCard.js";

export function Turn({
  turn,
  hasOrb,
  isCompact,
  onAnswer,
  onOther,
  onCardGrow,
  answerDisabled,
}: {
  turn: PresentedTurn;
  hasOrb: boolean;
  isCompact: boolean;
  onAnswer: (messageId: string, option: string) => void;
  onOther: () => void;
  onCardGrow?: (() => void) | undefined;
  answerDisabled: boolean;
}) {
  // Keep the orb with the assistant's first words in the turn, so narration
  // before a tool call does not push it down to the activity row. Turns with
  // no text (a bare tool or question) fall back to the last block.
  const firstTextIndex = turn.blocks.findIndex(
    (block) => block.kind === "text",
  );
  const orbBlockIndex =
    firstTextIndex === -1 ? turn.blocks.length - 1 : firstTextIndex;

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
        const blockHasOrb = hasOrb && index === orbBlockIndex;
        // A question card belongs to the words above it, so the orb's reserved
        // height would push the card away when that line is short. Let the card
        // start right after the text; the orb stays in the gutter beside it.
        const reserveOrbSpace = turn.blocks[index + 1]?.kind !== "question";

        switch (block.kind) {
          case "text":
            return (
              <AssistantMessage
                key={block.id}
                text={block.text}
                status={block.streaming ? "streaming" : "done"}
                final={block.final}
                hasOrb={blockHasOrb}
                reserveOrbSpace={reserveOrbSpace}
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
          case "question":
            return (
              <QuestionCard
                key={block.id}
                text={block.text}
                options={block.options}
                selected={block.selected}
                answered={block.answered}
                other={block.other}
                animate={block.animate === true}
                disabled={answerDisabled}
                hasOrb={blockHasOrb}
                isCompact={isCompact}
                onSelect={(option) => onAnswer(block.id, option)}
                onOther={onOther}
                onGrow={onCardGrow}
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
