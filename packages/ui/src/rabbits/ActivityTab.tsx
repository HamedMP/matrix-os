import { useEffect, useState } from "react";
import type { RabbitRun, RabbitRunDetail, RabbitRunStep } from "@matrix-os/contracts/rabbits";
import { RabbitsClientError, type RabbitsClient } from "./rabbits-client.js";

const TRIGGER = { chat: "Chat", schedule: "Schedule", hand_off: "Hand-off" } as const;
const RESULT: Record<RabbitRun["status"], string> = {
  queued: "Queued", running: "Running", waiting_person: "Waiting on you", waiting_capacity: "Waiting for its computer",
  blocked: "Blocked", completed: "Done", failed: "Failed", cancelled: "Cancelled",
};
const CAPABILITY: Record<RabbitRunStep["capability"], string> = {
  "routine.cli": "Run a routine command", "routine.propose": "Propose a routine", "routine.control": "Change a routine",
  "agent.task": "Hand a task to another agent", "browser.action": "Use the browser", "github.developer": "GitHub",
  "integration.inventory": "List connected apps", "integration.call": "Use a connected app", "integration.describe": "Read integration details",
  "jev.inbox": "Read the inbox", "mcp.inventory": "List tools", "mcp.describe": "Read tool details", "mcp.search": "Search tools",
  "mcp.call": "Use a tool", "memory.propose": "Suggest a memory", "memory.search": "Search memories",
  "interaction.create": "Ask you something", "artifact.write": "Write a file", "artifact.read": "Read a file",
};
const PHASE: Record<RabbitRunStep["phase"], string> = {
  prepared: "Waiting to run", dispatched: "Running", observed_complete: "Done", effect_unknown: "Result unknown",
};

function took(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  return `${Math.round(ms / 60_000)} min`;
}

const started = (at: string) => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** FR-19 selected run: its tool steps and, when one is waiting, the one-click approve (FR-15). */
function RunDetails({ client, rabbitId, taskId, onClose }: { client: RabbitsClient; rabbitId: string; taskId: string; onClose: () => void }) {
  const [detail, setDetail] = useState<RabbitRunDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [approving, setApproving] = useState<"idle" | "busy" | "done" | "failed">("idle");
  useEffect(() => {
    const controller = new AbortController();
    client.runDetail(rabbitId, taskId, controller.signal).then(setDetail, (error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[rabbits] run detail unavailable", error instanceof RabbitsClientError ? error.code : "UnknownError");
      setFailed(true);
    });
    return () => { controller.abort(); };
  }, [client, rabbitId, taskId]);
  const approve = async () => {
    if (!detail?.approval) return;
    setApproving("busy");
    try {
      await client.approve({ chatId: detail.approval.chatId, interactionId: detail.approval.interactionId, baseRevision: detail.approval.baseRevision });
      setApproving("done");
    } catch (error: unknown) {
      console.warn("[rabbits] approve failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
      setApproving("failed");
    }
  };
  return (
    <section className="matrix-rabbit-run-detail" aria-label="Run details">
      <header>
        <h3>{detail ? `${TRIGGER[detail.run.trigger]} run · ${started(detail.run.startedAt)}` : "Run"}</h3>
        <button type="button" className="matrix-rabbit-back" aria-label="Close run details" onClick={onClose}>Close</button>
      </header>
      {!detail && !failed ? <p className="matrix-rabbit-empty-line">Loading…</p> : null}
      {failed ? <p className="matrix-rabbit-empty-line" role="alert">This run couldn't load.</p> : null}
      {detail ? <>
        {detail.steps.length === 0 ? <p className="matrix-rabbit-empty-line">No tool steps in this run.</p> : (
          <ol className="matrix-rabbit-run-steps">
            {detail.steps.map((step, index) => (
              <li key={`${step.at}:${index}`}><span>{CAPABILITY[step.capability]}</span> <span className="matrix-rabbit-caption">{PHASE[step.phase]}</span></li>
            ))}
          </ol>
        )}
        {detail.truncated ? <p className="matrix-rabbit-caption">Showing the first {detail.steps.length} steps.</p> : null}
        {detail.approval ? (
          <div className="matrix-rabbit-run-approval">
            <strong>Waiting for your approval</strong>
            <p>{detail.approval.preview}</p>
            {approving === "done" ? <p className="matrix-rabbit-caption" role="status">Approved. It continues.</p> : (
              <button type="button" className="matrix-rabbits-primary" disabled={approving === "busy"} onClick={() => void approve()}>
                {approving === "busy" ? "Approving…" : "Approve"}
              </button>
            )}
            {approving === "failed" ? <p className="matrix-rabbit-empty-line" role="alert">Approval didn't go through. Try again.</p> : null}
          </div>
        ) : null}
      </> : null}
    </section>
  );
}

/** 3d.3 run history: started, took, trigger, result; 50 per page. A run opens to show its steps (FR-19). */
export function ActivityTab({ client, rabbitId }: { client: RabbitsClient; rabbitId: string }) {
  const [runs, setRuns] = useState<RabbitRun[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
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
              <td>
                <button type="button" className="matrix-rabbit-run-open" aria-label={`Open run started ${started(run.startedAt)}`}
                  aria-expanded={selected === run.taskId} onClick={() => setSelected(selected === run.taskId ? null : run.taskId)}>
                  {started(run.startedAt)}
                </button>
              </td>
              <td>{took(run.tookMs)}</td>
              <td>{TRIGGER[run.trigger]}</td>
              <td>{RESULT[run.status]}{run.pendingApproval ? " · Needs your approval" : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {selected ? <RunDetails key={selected} client={client} rabbitId={rabbitId} taskId={selected} onClose={() => setSelected(null)} /> : null}
      {failed ? <p className="matrix-rabbit-empty-line" role="alert">Older runs couldn't load. Try again.</p> : null}
      {cursor ? <button type="button" className="matrix-rabbit-back" onClick={() => { setFailed(false); void more(); }} disabled={loadingMore}>{loadingMore ? "Loading…" : "Show older runs"}</button> : null}
    </div>
  );
}
