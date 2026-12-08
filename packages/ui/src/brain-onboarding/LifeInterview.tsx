import { useState, type KeyboardEvent } from "react";
import type { BrainNotedChip, BrainOnboardingState } from "@matrix-os/contracts/brain";
import { NotedChips } from "./NotedChips.js";

/** C2 "Tell me about your life", typed (voice joins when WS-14's voice session exists). */
export interface LifeVoice {
  talking: boolean;
  caption: { text: string; provisional: boolean } | null;
  error: string | null;
  onStart(): void;
  onStop(): void;
}

export function LifeInterview({ session, busy, onAnswer, onNoted, onDone, voice = null }: {
  session: BrainOnboardingState;
  busy: boolean;
  /** Present when Her can be talked to; the text box stays as "type instead". */
  voice?: LifeVoice | null;
  onAnswer(text: string): void;
  onNoted(next: BrainNotedChip[]): void;
  onDone(): void;
}) {
  const [text, setText] = useState("");
  const question = [...session.transcript].reverse().find((turn) => turn.role === "matrix")?.text ?? "";
  const lastPerson = [...session.transcript].reverse().find((turn) => turn.role === "person");
  const send = () => {
    const value = text.trim();
    if (!value || busy) return;
    onAnswer(value);
    setText("");
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(); }
  };
  return (
    <div className="her-stage">
      <h1 className="her-title">Tell me about your life.</h1>
      <p className="her-subtitle">Who's around you, what keeps you busy, what you tend to forget.</p>
      {voice?.talking ? (
        <div className="her-card her-card--live" aria-live="polite">
          <div className="her-card__label">You · live</div>
          <p className={`her-card__caption${voice.caption?.provisional ? " is-provisional" : ""}`}>{voice.caption?.text || "Listening…"}</p>
          <div className="her-card__actions">
            <span className="her-footnote">Say “that's it” when you're done.</span>
            <button type="button" className="her-button her-button--ghost" onClick={voice.onStop}>Stop talking</button>
          </div>
        </div>
      ) : voice ? (
        <div className="her-footer"><button type="button" className="her-button" onClick={voice.onStart}>Talk instead</button></div>
      ) : null}
      {voice?.error ? <p className="her-error" role="alert">{voice.error}</p> : null}
      <div className="her-card">
        <div className="her-card__label">{lastPerson ? "Matrix" : "You"}</div>
        {lastPerson ? <p className="her-card__question">{question}</p> : null}
        <textarea
          className="her-card__input" value={text} rows={3} maxLength={4000} disabled={busy}
          placeholder={lastPerson ? "Keep going…" : "I live with Sam, we split the chores. I work at a design studio…"}
          aria-label="Tell Matrix about your life" onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown}
        />
        <div className="her-card__actions">
          <button type="button" className="her-button" disabled={busy || !text.trim()} onClick={send}>{busy ? "Noting…" : "Send"}</button>
        </div>
      </div>
      <NotedChips noted={session.noted} disabled={busy} onChange={onNoted} />
      <div className="her-footer">
        <button type="button" className="her-button her-button--primary" disabled={busy || session.noted.length === 0} onClick={onDone}>That's it</button>
      </div>
    </div>
  );
}
