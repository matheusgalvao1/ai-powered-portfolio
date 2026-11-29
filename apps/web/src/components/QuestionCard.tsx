import { ActivityIndicator } from "./Message.js";

// A question is a terminal assistant message: the visitor's next turn starts
// when they pick an option or type a reply. Once answered, the card stays in
// the transcript as a record of the choice instead of disappearing.
export function QuestionCard({
  text,
  options,
  selected,
  answered,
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
  disabled: boolean;
  hasOrb: boolean;
  isCompact: boolean;
  onSelect: (option: string) => void;
  // Focuses the main composer. A free-text answer is an ordinary chat message,
  // so the card never opens its own input.
  onOther: () => void;
}) {
  // A free-form answer never matches one of the offered labels, so it is shown
  // in the footer instead of a highlighted row.
  const otherSelected =
    selected !== undefined && !options.includes(selected);
  const otherLetter = String.fromCharCode(65 + options.length);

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
                  {String.fromCharCode(65 + index)}
                </span>
                <span className="question-option-label">{option}</span>
              </button>
            );
          })}
          <button
            type="button"
            className={`question-option${otherSelected ? " selected" : ""}`}
            disabled={disabled || answered}
            onClick={onOther}
          >
            <span className="question-option-letter" aria-hidden="true">
              {otherLetter}
            </span>
            <span className="question-option-label">Other (type on the chat)</span>
          </button>
        </div>
        {answered && !selected ? (
          <p className="question-answered">Answered in your next message.</p>
        ) : null}
        {otherSelected ? (
          <p className="question-answered">You answered: {selected}</p>
        ) : null}
      </div>
    </div>
  );
}
