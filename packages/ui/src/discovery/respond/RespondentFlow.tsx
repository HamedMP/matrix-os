import { useCallback, useEffect, useState } from "react";
import type { MyInterview, RespondentSession } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError } from "../client/discovery-client.js";
import type { RespondentTransport } from "./transport.js";
import { ConsentCard, Declined } from "./ConsentCard.js";
import { LiveInterview } from "./LiveInterview.js";
import { TranscriptReview } from "./TranscriptReview.js";
import { AfterShare } from "./AfterShare.js";

function messageOf(cause: unknown): string {
  return cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.";
}

/** Start and decline need an invitation (Codex P0-1); the generic 403 copy talks about admins. */
function notInvited(cause: unknown): string | null {
  return cause instanceof DiscoveryClientError && cause.code === "forbidden" ? "You are not invited to this interview. Ask the organiser for an invitation." : null;
}

/** One person's own interview in Matrix (R5 member path): consent → text interview → review → Share. */
export function RespondentFlow({ transport, interviewer, title, voiceAvailable, now }: { transport: RespondentTransport; interviewer?: string; title?: string; voiceAvailable: boolean; now: () => number }) {
  const [mine, setMine] = useState<MyInterview | null>(null);
  const [session, setSession] = useState<RespondentSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    transport.mine(controller.signal).then((result) => {
      setMine(result);
      setSession(result.session);
      setDeclined(result.declined && !result.session);
    }).catch((cause: unknown) => { if (!controller.signal.aborted) setError(messageOf(cause)); });
    return () => controller.abort();
  }, [transport]);

  /** Runs a session write; on a stale revision it reloads the server copy (the person's typed text stays in the box). */
  const write = useCallback(async (work: () => Promise<RespondentSession>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      setSession(await work());
      return true;
    } catch (cause: unknown) {
      if (cause instanceof DiscoveryClientError && cause.code === "revision_conflict" && session) {
        setSession(await transport.get(session.id));
        setError("This interview changed in another window. It is up to date now; try again.");
      } else {
        setError(messageOf(cause));
      }
      return false;
    } finally {
      setBusy(false);
    }
  }, [transport, session]);

  const sessionId = session?.id ?? null;
  const refresh = useCallback(() => {
    if (!sessionId) return;
    transport.get(sessionId).then(setSession).catch((cause: unknown) => setError(messageOf(cause)));
  }, [transport, sessionId]);

  /** Starts on the exact card shown; if the organiser changed it meanwhile, show the new card and ask again. */
  const start = async () => {
    if (!mine) return;
    setBusy(true);
    setError(null);
    try {
      setSession(await transport.start(mine.consentCard.cardHash));
      setDeclined(false);
    } catch (cause: unknown) {
      if (cause instanceof DiscoveryClientError && cause.code === "revision_conflict") {
        setMine(await transport.mine());
        setError("The consent card changed while you were reading. Please read it again before you start.");
      } else setError(notInvited(cause) ?? messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const decline = async () => {
    if (!mine) return;
    setBusy(true);
    try {
      await transport.decline(mine.consentCard.cardHash);
      setDeclined(true);
    } catch (cause: unknown) {
      if (cause instanceof DiscoveryClientError && cause.code === "revision_conflict") {
        setMine(await transport.mine());
        setError("The consent card changed while you were reading. Please read it again.");
      } else setError(notInvited(cause) ?? messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (confirm: string) => {
    if (!session) return;
    setBusy(true);
    try {
      await transport.deleteEverything(session.id, confirm);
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
          ? <Declined onAnswerInWriting={() => void start()} />
          : <ConsentCard title={title || mine.interviewTitle || "Before we start"} interviewer={interviewer ?? mine.interviewer} text={mine.consentCard.text} voiceAvailable={voiceAvailable} busy={busy} onStart={() => void start()} onDecline={() => void decline()} />}
      </div>
    );
  }
  if (session.state === "active" || session.state === "paused") {
    return (
      <div className="mdisc-respond">
        {banner}
        <LiveInterview session={session} now={now()} busy={busy} onRefresh={refresh} {...(transport.voice ? { voice: transport.voice } : {})}
          onAnswer={(text) => write(() => transport.answer(session.id, session.revision, text))}
          onPause={() => void write(() => transport.control(session.id, session.revision, "pause"))}
          onResume={() => void write(() => transport.control(session.id, session.revision, "resume"))}
          onEnd={() => void write(() => transport.control(session.id, session.revision, "end"))} />
      </div>
    );
  }
  if (session.state === "ended") {
    return (
      <div className="mdisc-respond">
        {banner}
        <TranscriptReview session={session} now={now()} busy={busy}
          onEdit={(seq, text) => write(() => transport.editSegment(session.id, seq, session.revision, text))}
          onShare={(choices) => void write(() => transport.share(session.id, session.revision, choices))}
          onDelete={(confirm) => void remove(confirm)} />
      </div>
    );
  }
  return <AfterShare transport={transport} label={session.hiddenNameLabel} shared={session.state === "shared"} />;
}
