import { useEffect, useState } from "react";
import type { RabbitRun } from "@matrix-os/contracts/rabbits";
import type { RabbitsClient } from "./rabbits-client.js";

const TRIGGER = { chat: "Chat", schedule: "Schedule", hand_off: "Hand-off" } as const;
const RESULT: Record<RabbitRun["status"], string> = {
  queued: "Queued", running: "Running", waiting_person: "Waiting on you", waiting_capacity: "Waiting for its computer",
  blocked: "Blocked", completed: "Done", failed: "Failed", cancelled: "Cancelled",
};

function took(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** 3d.3 run history: started, took, trigger, result; 50 per page. */
export function ActivityTab({ client, rabbitId }: { client: RabbitsClient; rabbitId: string }) {
  const [runs, setRuns] = useState<RabbitRun[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    let cancelled = false;
    client.activity(rabbitId).then(
      (page) => { if (!cancelled) { setRuns(page.runs); setCursor(page.nextCursor); } },
      (error: unknown) => {
        console.warn("[rabbits] activity unavailable", error instanceof Error ? error.name : "UnknownError");
        if (!cancelled) setFailed(true);
      },
    );
    return () => { cancelled = true; };
  }, [client, rabbitId]);
  const more = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await client.activity(rabbitId, cursor);
      setRuns((current) => [...(current ?? []), ...page.runs]);
      setCursor(page.nextCursor);
    } catch (error: unknown) {
      console.warn("[rabbits] activity page unavailable", error instanceof Error ? error.name : "UnknownError");
      setFailed(true);
    } finally {
      setLoadingMore(false);
    }
  };
  if (failed && runs === null) return <p className="matrix-rabbit-empty-line">Activity couldn't load.</p>;
  if (runs === null) return null;
  if (runs.length === 0) return <p className="matrix-rabbit-empty-line">No runs yet.</p>;
  return (
    <div className="matrix-rabbit-activity">
      <table>
        <thead><tr><th scope="col">Started</th><th scope="col">Took</th><th scope="col">Trigger</th><th scope="col">Result</th></tr></thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.taskId}>
              <td>{new Date(run.startedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</td>
              <td>{took(run.tookMs)}</td>
              <td>{TRIGGER[run.trigger]}</td>
              <td>{RESULT[run.status]}{run.pendingApproval ? " · Needs your approval" : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {failed ? <p className="matrix-rabbit-empty-line" role="alert">Older runs couldn't load. Try again.</p> : null}
      {cursor ? <button type="button" className="matrix-rabbit-back" onClick={() => { setFailed(false); void more(); }} disabled={loadingMore}>{loadingMore ? "Loading…" : "Show older runs"}</button> : null}
    </div>
  );
}
