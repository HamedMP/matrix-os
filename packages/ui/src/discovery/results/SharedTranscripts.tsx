import { useEffect, useState } from "react";
import type { SharedTranscript } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { EmptyTile } from "../empty/EmptyTiles.js";

/** Transcripts people chose to share, labelled by R12 attribution (never identity unless they opted in). */
export function SharedTranscripts({ client, programmeId, interviewId }: { client: DiscoveryClient; programmeId: string; interviewId: string }) {
  const [items, setItems] = useState<SharedTranscript[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    client.sessions.transcripts(programmeId, interviewId, controller.signal)
      .then((result) => setItems(result.items))
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again."); });
    return () => controller.abort();
  }, [client, programmeId, interviewId]);
  if (error) return <p className="mdisc-error" role="alert">{error}</p>;
  if (!items) return null;
  if (!items.length) return <div className="mdisc-tile-wrap"><EmptyTile kind="responses" /></div>;
  return (
    <ul className="mdisc-shared-list">
      {items.map((item) => (
        <li key={item.sessionId} className="mdisc-card">
          <details>
            <summary><strong>{item.attribution}</strong> <span className="mdisc-muted">· {item.minutes} min · shared {new Date(item.sharedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span></summary>
            <ol className="mdisc-transcript">
              {item.segments.map((segment) => <li key={segment.seq}><span className={segment.speaker === "interviewer" ? "mdisc-speaker-ai" : "mdisc-muted"}>{segment.speaker === "interviewer" ? "Interviewer" : item.attribution}</span><p>{segment.text}</p></li>)}
            </ol>
          </details>
        </li>
      ))}
    </ul>
  );
}
