import { Keyboard, ShieldCheck } from "lucide-react";

/** The versioned consent card (R6), in Matrix. Nothing is recorded before "Answer in writing". */
export function ConsentCard({ title, interviewer, text, voiceAvailable, busy, onStart, onDecline }: {
  title: string;
  interviewer: string;
  text: string;
  voiceAvailable: boolean;
  busy: boolean;
  onStart: () => void;
  onDecline: () => void;
}) {
  return (
    <section className="mdisc-card mdisc-consent" aria-labelledby="mdisc-consent-title">
      <span className="mdisc-avatar mdisc-avatar-hero" aria-hidden="true">{interviewer.slice(0, 1)}</span>
      <h2 id="mdisc-consent-title">{title}</h2>
      <p className="mdisc-muted">{interviewer} · Discovery interview</p>
      <div className="mdisc-consent-text"><ShieldCheck size={16} aria-hidden="true" /><p>{text}</p></div>
      <p className="mdisc-muted">{voiceAvailable ? "Start in writing; you can switch to Answer by voice at any question." : "Voice is not available right now. You can answer in writing."}</p>
      <div className="mdisc-consent-actions">
        <button type="button" className="mdisc-button" disabled={busy} onClick={onDecline}>Not now</button>
        <button type="button" className="mdisc-button mdisc-button-dark" disabled={busy} onClick={onStart}><Keyboard size={14} aria-hidden="true" /> Answer in writing</button>
      </div>
    </section>
  );
}

export function Declined({ onAnswerInWriting }: { onAnswerInWriting: () => void }) {
  return (
    <section className="mdisc-card mdisc-consent">
      <h2>No problem</h2>
      <p className="mdisc-muted">Nothing was recorded. The organiser only sees that you said no.</p>
      <button type="button" className="mdisc-button" onClick={onAnswerInWriting}>Answer in writing instead</button>
    </section>
  );
}
