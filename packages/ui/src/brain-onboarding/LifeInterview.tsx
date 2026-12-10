import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Mic } from "lucide-react";
import type { BrainNotedChip, BrainOnboardingState } from "@matrix-os/contracts/brain";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { NotedChips } from "./NotedChips.js";
import { VoiceWaveform } from "../voice/VoiceWaveform.js";
import { useTalkLevels } from "../voice/talk-levels.js";
import type { TalkPhase } from "../voice/talk-model.js";
import rabbitListening from "./assets/her-rabbit-listening.png";

/** C2 "Tell me about your life", typed (voice joins when WS-14's voice session exists). */
export interface LifeVoice {
  talking: boolean;
  phase: TalkPhase;
  label: string;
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
  const [confirmVoiceStop, setConfirmVoiceStop] = useState(false);
  const typingInput = useRef<HTMLTextAreaElement>(null);
  const focusTyping = useRef(false);
  useEffect(() => {
    if (!voice?.talking && !busy && focusTyping.current && typingInput.current) {
      focusTyping.current = false;
      typingInput.current.focus();
    }
  }, [voice?.talking, busy]);
  const question = [...session.transcript].reverse().find((turn) => turn.role === "matrix")?.text ?? "";
  const lastPerson = [...session.transcript].reverse().find((turn) => turn.role === "person");
  const send = () => {
    const value = text.trim();
    if (!value || busy) return;
    onAnswer(value);
    setText("");
  };
  const switchToTyping = () => {
    focusTyping.current = true;
    setConfirmVoiceStop(false);
    voice?.onStop();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(); }
  };
  return (
    <div className={`her-stage her-stage--interview${voice?.talking ? " her-stage--interview-live" : ""}`}>
      <header className="her-interview-heading">
        <h1 className="her-title">Tell me about your life.</h1>
        <p className="her-subtitle">Who's around you, what keeps you busy, what you tend to forget.</p>
      </header>
      {voice?.error ? <p className="her-error" role="alert">{voice.error}</p> : null}
      {voice?.talking ? (
        <div className="her-card her-card--live">
          <div className="her-card__label"><Mic size={14} aria-hidden="true" />{voice.phase === "listening" ? "You · live" : "Transcript"}</div>
          <p aria-live="polite" className={`her-card__caption${voice.caption?.provisional ? " is-provisional" : ""}`}>
            {voice.caption?.text || lastPerson?.text || "Your words will appear here."}
          </p>
        </div>
      ) : (
        <div className="her-card">
          <div className="her-card__label">{lastPerson ? "Matrix" : "You"}</div>
          {lastPerson ? <p className="her-card__question">{question}</p> : null}
          <textarea
            ref={typingInput} className="her-card__input" value={text} rows={3} maxLength={4000} disabled={busy}
            placeholder={lastPerson ? "Keep going…" : "I live with Sam, we split the chores. I work at a design studio…"}
            aria-label="Tell Matrix about your life" onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown}
          />
          <div className="her-card__actions">
            {voice && <button type="button" className="her-button her-button--ghost" onClick={voice.onStart}>Talk instead</button>}
            <button type="button" className="her-button" disabled={busy || !text.trim()} onClick={send}>{busy ? "Noting…" : "Send"}</button>
          </div>
        </div>
      )}
      <NotedChips noted={session.noted} disabled={busy} onChange={onNoted} />
      {voice?.talking ? (
        <>
          <InterviewVoiceStatus phase={voice.phase} label={voice.label} />
          {voice.phase === "listening" && <p className="her-footnote her-interview-cue">Say “that’s it” to submit your answer.</p>}
          <div className="her-footer">
            <button type="button" className="her-button" onClick={() => setConfirmVoiceStop(true)}>Type instead</button>
          </div>
          <StudioDialog open={confirmVoiceStop} onClose={() => setConfirmVoiceStop(false)} title="Switch to typing?"
            description="Say “that’s it” before switching to submit your answer. If you stop now, any unsubmitted words will be lost."
            footer={<>
              <button type="button" className="her-button her-button--primary" onClick={() => setConfirmVoiceStop(false)}>Keep talking</button>
              <button type="button" className="her-button" onClick={switchToTyping}>Stop and type</button>
            </>} />
        </>
      ) : <div className="her-footer">
        <button type="button" className="her-button her-button--primary" disabled={busy || session.noted.length === 0} onClick={onDone}>That's it</button>
      </div>}
    </div>
  );
}

function InterviewVoiceStatus({ phase, label }: { phase: TalkPhase; label: string }) {
  const levels = useTalkLevels();
  const level = phase === "listening" ? levels.input : phase === "speaking" ? levels.output : 0;
  return <div className="her-interview-status" role="status">
    <span className="her-interview-orb"><img src={rabbitListening} alt="" width={32} height={32} /></span>
    <VoiceWaveform level={level * 6} bars={9} height={22} tone="var(--studio-status-info, var(--her-ok))" />
    <span>{label}</span>
  </div>;
}
