import { useCallback, useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import type { MyInterview, RespondentSession } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { ConsentCard, Declined } from "./ConsentCard.js";
import { LiveInterview } from "./LiveInterview.js";
import { TranscriptReview } from "./TranscriptReview.js";

function messageOf(cause: unknown): string {
  return cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.";
}

/** One person's own interview in Matrix (R5 member path): consent → text interview → review → Share. */
export function RespondentFlow({ client, programmeId, interviewId, interviewer, title, voiceAvailable, now }: { client: DiscoveryClient; programmeId: string; interviewId: string; interviewer: string; title: string; voiceAvailable: boolean; now: () => number }) {
  const [mine, setMine] = useState<MyInterview | null>(null);
  const [session, setSession] = useState<RespondentSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    client.sessions.mine(programmeId, interviewId, controller.signal).then((result) => {
      setMine(result);
      setSession(result.session);
      setDeclined(result.declined && !result.session);
    }).catch((cause: unknown) => { if (!controller.signal.aborted) setError(messageOf(cause)); });
    return () => controller.abort();
  }, [client, programmeId, interviewId]);

  /** Runs a session write; on a stale revision it reloads the server copy (the person's typed text stays in the box). */
  const write = useCallback(async (work: () => Promise<RespondentSession>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      setSession(await work());
      return true;
    } catch (cause: unknown) {
      if (cause instanceof DiscoveryClientError && cause.code === "revision_conflict" && session) {
        setSession(await client.sessions.get(session.id));
        setError("This interview changed in another window. It is up to date now; try again.");
      } else {
        setError(messageOf(cause));
      }
      return false;
    } finally {
      setBusy(false);
    }
  }, [client, session]);

  const start = () => void write(() => client.sessions.start(programmeId, interviewId)).then((ok) => { if (ok) setDeclined(false); });
  const decline = async () => {
    setBusy(true);
    try {
      await client.sessions.decline(programmeId, interviewId);
      setDeclined(true);
    } catch (cause: unknown) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (confirm: string) => {
    if (!session) return;
    setBusy(true);
    try {
      await client.sessions.deleteEverything(session.id, confirm);
      setSession(null);
    } catch (cause: unknown) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  if (!mine) return error ? <p className="mdisc-error" role="alert">{error}</p> : null;
  const banner = error ? <p className="mdisc-error" role="alert">{error}</p> : null;

  if (!session) {
    return (
      <div className="mdisc-respond">
        {banner}
        {declined
          ? <Declined onAnswerInWriting={start} />
          : <ConsentCard title={title || "Before we start"} interviewer={interviewer} text={mine.consentCard.text} voiceAvailable={voiceAvailable} busy={busy} onStart={start} onDecline={() => void decline()} />}
      </div>
    );
  }
  if (session.state === "active" || session.state === "paused") {
    return (
      <div className="mdisc-respond">
        {banner}
        <LiveInterview session={session} now={now()} busy={busy}
          onAnswer={(text) => write(() => client.sessions.answer(session.id, session.revision, text))}
          onPause={() => void write(() => client.sessions.control(session.id, session.revision, "pause"))}
          onResume={() => void write(() => client.sessions.control(session.id, session.revision, "resume"))}
          onEnd={() => void write(() => client.sessions.control(session.id, session.revision, "end"))} />
      </div>
    );
  }
  if (session.state === "ended") {
    return (
      <div className="mdisc-respond">
        {banner}
        <TranscriptReview session={session} now={now()} busy={busy}
          onEdit={(seq, text) => write(() => client.sessions.editSegment(session.id, seq, session.revision, text))}
          onShare={(choices) => void write(() => client.sessions.share(session.id, session.revision, choices))}
          onDelete={(confirm) => void remove(confirm)} />
      </div>
    );
  }
  return (
    <section className="mdisc-card mdisc-consent" aria-live="polite">
      <CheckCircle2 size={28} aria-hidden="true" className="mdisc-success-icon" />
      <h2>{session.state === "shared" ? "Shared. Thank you." : "This interview is closed."}</h2>
      <p className="mdisc-muted">{session.state === "shared" ? `Your answers now count toward the programme as “${session.hiddenNameLabel}” unless you chose to show your name.` : "Nothing more to do here."}</p>
    </section>
  );
}
