"use client";

/**
 * The composer: protected core (spec 2797), always on screen, drawn by the
 * host and never by a view. Design: SysComposer (rest, typing, thinking, done)
 * and Main. Centred on an empty board with quiet suggestions under it; docked
 * at the bottom once a view exists.
 */
import { useEffect, useRef, type FormEvent } from "react";
import { ArrowUpStemIcon } from "@/lib/hugeicons";
import { ComposerStatus } from "./ComposerStatus";

const WORKING_NOTE = "Matrix is building your view…";

export interface ComposerProps {
  empty: boolean;
  suggestions: readonly string[];
  text: string;
  onText(text: string): void;
  busy: boolean;
  note: string | null;
  error: string | null;
  onSubmit(event: FormEvent<HTMLFormElement>): void;
  onSuggestion(words: string): void;
}

export function Composer({ empty, suggestions, text, onText, busy, note, error, onSubmit, onSuggestion }: ComposerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const wasBusy = useRef(busy);
  const canSend = !busy && text.trim().length > 0;

  // The field is replaced by the working line during a turn; give the keyboard back when it returns.
  useEffect(() => {
    if (wasBusy.current && !busy) inputRef.current?.focus();
    wasBusy.current = busy;
  }, [busy]);

  return (
    <form className="bb-dock" onSubmit={onSubmit}>
      <ComposerStatus note={busy ? null : note} error={error} />
      <div className="bb-pill" data-busy={busy || undefined}>
        <span className="bb-orbslot" aria-hidden>
          <span className="bb-orb" />
          {busy ? <span className="bb-ring" /> : null}
        </span>
        {busy ? (
          <p role="status" className="bb-working">{WORKING_NOTE}</p>
        ) : (
          <input
            ref={inputRef}
            className="bb-input"
            aria-label="Tell Matrix what you want"
            value={text}
            onChange={(event) => onText(event.target.value)}
            placeholder="Talk to your Matrix"
            maxLength={8000}
            autoComplete="off"
            enterKeyHint="send"
          />
        )}
        <button type="submit" className="bb-send" data-busy={busy || undefined} aria-label={busy ? "Matrix is working" : "Send"} disabled={!canSend}>
          <ArrowUpStemIcon size={18} strokeWidth={2} aria-hidden />
        </button>
      </div>
      {empty ? (
        <div className="bb-suggestions">
          {suggestions.map((suggestion) => (
            <button key={suggestion} type="button" className="bb-suggestion" disabled={busy} onClick={() => onSuggestion(suggestion)}>
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}
    </form>
  );
}
