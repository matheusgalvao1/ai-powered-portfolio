import { useEffect, useLayoutEffect, useState } from "react";
import { optionLetter } from "@portfolio/shared";
import {
  QUESTION_OPTION_STAGGER_MS,
  revealedCharacterCount,
} from "../lib/typewriter.js";
import { ActivityIndicator } from "./Message.js";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

// A question arrives as one event, but it reads better at the same pace as an
// assistant answer: the text types out, then its choices arrive one by one.
// Both paces live in lib/typewriter.ts, so this card, streamed answers, and the
// welcome line never drift apart.
function useReveal(text: string, animate: boolean) {
  const [reducedMotion] = useState(prefersReducedMotion);
  const shouldAnimate = animate && !reducedMotion;
  const [revealedLength, setRevealedLength] = useState(() =>
    shouldAnimate ? 0 : text.length,
  );

  useEffect(() => {
    if (!shouldAnimate) {
      setRevealedLength(text.length);
      return;
    }

    let frame: number | null = null;
    const startedAt = performance.now();

    const reveal = (now: number) => {
      const revealed = revealedCharacterCount(now - startedAt, text.length);
      setRevealedLength(revealed);
      if (revealed < text.length) {
        frame = requestAnimationFrame(reveal);
      }
    };

    frame = requestAnimationFrame(reveal);
    return () => {
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [shouldAnimate, text]);

  return {
    shouldAnimate,
    text: shouldAnimate ? text.slice(0, revealedLength) : text,
    textComplete: !shouldAnimate || revealedLength >= text.length,
  };
}

// Choices wait for the question to finish typing, then arrive one by one. Once
// the visitor has answered, everything is shown at once: the card is a record
// of the choice, not an animation.
function useOptionCount(
  total: number,
  animate: boolean,
  textComplete: boolean,
  answered: boolean,
): number {
  const [visible, setVisible] = useState(() => (animate ? 0 : total));

  useEffect(() => {
    if (!animate || answered) {
      setVisible(total);
      return;
    }
    if (!textComplete) {
      setVisible(0);
      return;
    }

    let shown = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const revealNext = () => {
      shown += 1;
      setVisible(shown);
      if (shown < total) {
        timer = setTimeout(revealNext, QUESTION_OPTION_STAGGER_MS);
      }
    };

    revealNext();
    return () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [animate, answered, textComplete, total]);

  return animate && !answered ? Math.min(visible, total) : total;
}

// A question ends the assistant's turn: the visitor's next turn starts when
// they pick an option or type a reply. Once answered, the card stays in the
// transcript as the record of the choice instead of disappearing.
export function QuestionCard({
  text,
  options,
  selected,
  answered,
  other,
  animate,
  disabled,
  hasOrb,
  isCompact,
  onSelect,
  onOther,
  onGrow,
}: {
  text: string;
  options: string[];
  selected?: string | undefined;
  answered: boolean;
  // The visitor answered in their own words; their reply is the message
  // right after the card.
  other: boolean;
  animate: boolean;
  disabled: boolean;
  hasOrb: boolean;
  isCompact: boolean;
  onSelect: (option: string) => void;
  // Focuses the main composer. A free-text answer is an ordinary chat message,
  // so the card never opens its own input.
  onOther: () => void;
  // Lets the transcript follow the card as it grows; the chat stays in place
  // when the reader has scrolled up.
  onGrow?: (() => void) | undefined;
}) {
  // An answered card is a record, not an entrance: show it whole right away.
  const { shouldAnimate, text: shownText, textComplete } = useReveal(
    text,
    animate && !answered,
  );
  const totalOptions = options.length + 1;
  const visibleOptions = useOptionCount(
    totalOptions,
    shouldAnimate,
    textComplete,
    answered,
  );
  const optionClassName = `question-option${shouldAnimate ? " entering" : ""}`;

  // Follow the card as it grows, exactly like streamed answer text: scroll
  // before paint so the newly revealed line or option is not below the fold.
  useLayoutEffect(() => {
    if (shouldAnimate) {
      onGrow?.();
    }
  }, [onGrow, shouldAnimate, shownText.length, visibleOptions]);

  return (
    <div className={`message assistant question${hasOrb ? " last" : ""}`}>
      {hasOrb ? (
        <ActivityIndicator state="connecting" size={64} showOrb={!isCompact} />
      ) : null}
      <div className="question-card">
        <p className="question-text">{shownText}</p>
        <div className="question-options" role="group" aria-label="Choose an answer">
          {options.slice(0, visibleOptions).map((option, index) => {
            const isSelected = selected === option;
            return (
              <button
                key={option}
                type="button"
                className={`${optionClassName}${isSelected ? " selected" : ""}`}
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
          {visibleOptions > options.length ? (
            <button
              type="button"
              className={`${optionClassName}${other ? " selected" : ""}`}
              disabled={disabled || answered}
              aria-pressed={other}
              onClick={onOther}
            >
              <span className="question-option-letter" aria-hidden="true">
                {optionLetter(options.length)}
              </span>
              <span className="question-option-label">Other (type on the chat)</span>
            </button>
          ) : null}
        </div>
        {/* Cards answered before the Other row could be marked. */}
        {answered && !selected && !other ? (
          <p className="question-answered">Answered in your next message.</p>
        ) : null}
      </div>
    </div>
  );
}
