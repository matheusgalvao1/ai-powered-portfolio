import type { PresentedTurn } from "../lib/presentation.js";
import { ActivityRow, AssistantMessage, Message } from "./Message.js";
import { QuestionCard } from "./QuestionCard.js";

export function Turn({
  turn,
  hasOrb,
  isCompact,
  onAnswer,
  onOther,
  answerDisabled,
}: {
  turn: PresentedTurn;
  hasOrb: boolean;
  isCompact: boolean;
  onAnswer: (messageId: string, option: string) => void;
  onOther: () => void;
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
          case "question":
            return (
              <QuestionCard
                key={block.id}
                text={block.text}
                options={block.options}
                selected={block.selected}
                answered={block.answered}
                other={block.other}
                disabled={answerDisabled}
                hasOrb={blockHasOrb}
                isCompact={isCompact}
                onSelect={(option) => onAnswer(block.id, option)}
                onOther={onOther}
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
