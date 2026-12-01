import { optionLetter } from "@portfolio/shared";
import { ActivityIndicator } from "./Message.js";

// A question ends the assistant's turn: the visitor's next turn starts when
// they pick an option or type a reply. Once answered, the card stays in the
// transcript as the record of the choice instead of disappearing.
export function QuestionCard({
  text,
  options,
  selected,
  answered,
  other,
  disabled,
  hasOrb,
  isCompact,
  onSelect,
  onOther,
}: {
  text: string;
  options: string[];
  selected?: string | undefined;
  answered: boolean;
  // The visitor answered in their own words; their reply is the message
  // right after the card.
  other: boolean;
  disabled: boolean;
  hasOrb: boolean;
  isCompact: boolean;
  onSelect: (option: string) => void;
  // Focuses the main composer. A free-text answer is an ordinary chat message,
  // so the card never opens its own input.
  onOther: () => void;
}) {
  return (
    <div className={`message assistant question${hasOrb ? " last" : ""}`}>
      {hasOrb ? (
        <ActivityIndicator state="connecting" size={64} showOrb={!isCompact} />
      ) : null}
      <div className="question-card">
        <p className="question-text">{text}</p>
        <div className="question-options" role="group" aria-label="Choose an answer">
          {options.map((option, index) => {
            const isSelected = selected === option;
            return (
              <button
                key={option}
                type="button"
                className={`question-option${isSelected ? " selected" : ""}`}
                disabled={disabled || answered}
                aria-pressed={isSelected}
                onClick={() => onSelect(option)}
              >
                <span className="question-option-letter" aria-hidden="true">
                  {optionLetter(index)}
                </span>
                <span className="question-option-label">{option}</span>
              </button>
            );
          })}
          <button
            type="button"
            className={`question-option${other ? " selected" : ""}`}
            disabled={disabled || answered}
            aria-pressed={other}
            onClick={onOther}
          >
            <span className="question-option-letter" aria-hidden="true">
              {optionLetter(options.length)}
            </span>
            <span className="question-option-label">Other (type on the chat)</span>
          </button>
        </div>
        {/* Cards answered before the Other row could be marked. */}
        {answered && !selected && !other ? (
          <p className="question-answered">Answered in your next message.</p>
        ) : null}
      </div>
    </div>
  );
}
