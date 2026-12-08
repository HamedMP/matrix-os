import { useCallback, useEffect, useState } from "react";
import type { SharedTranscript } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { EmptyTile } from "../empty/EmptyTiles.js";

const messageOf = (cause: unknown) => (cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");

/** Transcripts people chose to share, newest first, labelled by R12 attribution (never identity unless they opted in). */
export function SharedTranscripts({ client, programmeId, interviewId }: { client: DiscoveryClient; programmeId: string; interviewId: string }) {
  const [items, setItems] = useState<SharedTranscript[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  /** Transcripts are released once 3 people have shared (k=3), so nobody can be singled out. */
  const [waitingFor, setWaitingFor] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFirst = useCallback(async (signal: AbortSignal) => {
    try {
      const page = await client.sessions.transcripts(programmeId, interviewId, signal);
      if (signal.aborted) return;
      setItems(page.items);
      setNext(page.nextCursor);
      setWaitingFor(page.waitingFor);
    } catch (cause: unknown) {
      if (!signal.aborted) setError(messageOf(cause));
    }
  }, [client, programmeId, interviewId]);

  useEffect(() => {
    const controller = new AbortController();
    void loadFirst(controller.signal);
    return () => controller.abort();
  }, [loadFirst]);

  const loadOlder = async () => {
    if (!next) return;
    setLoadingMore(true);
    try {
      const page = await client.sessions.transcripts(programmeId, interviewId, undefined, next);
      setItems((current) => [...(current ?? []), ...page.items.filter((item) => !(current ?? []).some((c) => c.sessionId === item.sessionId))]);
      setNext(page.nextCursor);
    } catch (cause: unknown) {
      setError(messageOf(cause));
    } finally {
      setLoadingMore(false);
    }
  };
  if (error) return <p className="mdisc-error" role="alert">{error}</p>;
  if (!items) return null;
  if (!items.length && waitingFor > 0) return <div className="mdisc-empty-state"><strong>Transcripts appear once 3 people have shared</strong><p className="mdisc-muted">{waitingFor} more {waitingFor === 1 ? "person needs" : "people need"} to share, so nobody can be singled out.</p></div>;
  if (!items.length) return <div className="mdisc-tile-wrap"><EmptyTile kind="responses" /></div>;
  return (
    <>
    <ul className="mdisc-shared-list">
      {items.map((item) => (
        <li key={item.sessionId} className="mdisc-card">
          <details>
            <summary><strong>{item.attribution}</strong> <span className="mdisc-muted">· shared {new Date(`${item.sharedOn}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span></summary>
            <ol className="mdisc-transcript">
              {item.segments.map((segment) => <li key={segment.seq}><span className={segment.speaker === "interviewer" ? "mdisc-speaker-ai" : "mdisc-muted"}>{segment.speaker === "interviewer" ? "Interviewer" : item.attribution}</span><p>{segment.text}</p></li>)}
            </ol>
          </details>
        </li>
      ))}
    </ul>
    {next ? <button type="button" className="mdisc-button" disabled={loadingMore} onClick={() => void loadOlder()}>{loadingMore ? "Loading…" : "Load older transcripts"}</button> : null}
    </>
  );
}
