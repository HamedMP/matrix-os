"use client";

/**
 * A `compose.ask` question (spec 2797 → WebSocket): one question and a few
 * answers, drawn by the host above the composer, never by a view. The owner
 * can also answer in their own words in the composer ("or say another").
 */
import type { ComposeAsk } from "./types";

export function AskCard({ ask, onAnswer }: { ask: ComposeAsk; onAnswer(questionId: string, answer: string): void }) {
  return (
    <div role="group" aria-label={ask.text} className="bb-ask" data-host-surface="ask">
      <p>{ask.text}</p>
      {ask.options.map((option) => (
        <button key={option} type="button" className="bb-answer" onClick={() => onAnswer(ask.questionId, option)}>
          {option}
        </button>
      ))}
    </div>
  );
}
