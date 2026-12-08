import { useState } from "react";
import { CheckCircle2, Circle, CircleDot, Pause, Play, Square } from "lucide-react";
import { SESSION_LIMITS, type RespondentSession } from "@matrix-os/contracts/discovery";
import { currentQuestion, elapsedLabel } from "./session-view.js";
import type { RespondentTransport } from "./transport.js";
import { VoiceAnswer } from "./VoiceAnswer.js";

/** 78.5 Live, text mode ("Type instead"): topic progress, timer, the question, an answer box and the transcript. */
export function LiveInterview({ session, now, busy, voice, onAnswer, onPause, onResume, onEnd, onRefresh }: {
  session: RespondentSession;
  now: number;
  busy: boolean;
  onAnswer: (text: string) => Promise<boolean>;
  onPause: () => void;
  onResume: () => void;
  onEnd: () => void;
  voice?: RespondentTransport["voice"];
  onRefresh?: () => void;
}) {
  const [text, setText] = useState("");
  const question = currentQuestion(session);
  const paused = session.state === "paused";
  const submit = async () => {
    if (!text.trim() || busy) return;
    if (await onAnswer(text.trim())) setText("");
  };
  return (
    <div className="mdisc-live">
      <header className="mdisc-live-head">
        <strong>{session.interviewTitle}</strong>
        <span className="mdisc-muted">{paused ? "Paused" : "Live"}</span>
        <ol className="mdisc-topics" aria-label="Topics">
          {session.topics.map((topic) => (
            <li key={topic.id} className={`mdisc-topic-${topic.state}`}>
              {topic.state === "done" ? <CheckCircle2 size={12} aria-hidden="true" /> : topic.state === "current" ? <CircleDot size={12} aria-hidden="true" /> : <Circle size={12} aria-hidden="true" />}
              {topic.title}
            </li>
          ))}
        </ol>
        <span className="mdisc-timer" aria-label="Time">{elapsedLabel(session, now)} / {String(session.maxMinutes).padStart(2, "0")}:00</span>
      </header>
      <div className="mdisc-live-grid">
        <div className="mdisc-live-main">
          <span className="mdisc-avatar mdisc-avatar-hero" aria-hidden="true">{session.interviewer.slice(0, 1)}</span>
          <div className="mdisc-card mdisc-question">
            <span className="mdisc-eyebrow">{session.interviewer}</span>
            <h3>{question?.text ?? ""}</h3>
            <span className="mdisc-eyebrow">You</span>
            <textarea aria-label="Your answer" rows={4} value={text} maxLength={SESSION_LIMITS.answerMax} disabled={paused || busy} placeholder="Type your answer"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); } }} />
          </div>
          <div className="mdisc-live-controls">
            {paused
              ? <button type="button" className="mdisc-button" disabled={busy} onClick={onResume}><Play size={14} aria-hidden="true" /> Resume</button>
              : <button type="button" className="mdisc-button" disabled={busy} onClick={onPause}><Pause size={14} aria-hidden="true" /> Pause</button>}
            <button type="button" className="mdisc-button mdisc-button-dark" disabled={paused || busy || !text.trim()} onClick={() => void submit()}>Send answer</button>
            {voice && onRefresh ? <VoiceAnswer sessionId={session.id} voice={voice} disabled={paused || busy} onRefresh={onRefresh} onUnsentAnswer={setText} /> : null}
            <button type="button" className="mdisc-button mdisc-button-danger" disabled={busy} onClick={onEnd}><Square size={14} aria-hidden="true" /> End interview</button>
          </div>
        </div>
        <aside className="mdisc-live-side" aria-label="Transcript">
          <h3>Transcript</h3>
          <ol className="mdisc-transcript">
            {session.segments.map((segment) => (
              <li key={segment.seq}><span className={segment.speaker === "interviewer" ? "mdisc-speaker-ai" : "mdisc-muted"}>{segment.speaker === "interviewer" ? session.interviewer : "You"}</span><p>{segment.text}</p></li>
            ))}
          </ol>
          <p className="mdisc-muted">You review and fix this before it is shared.</p>
        </aside>
      </div>
    </div>
  );
}
