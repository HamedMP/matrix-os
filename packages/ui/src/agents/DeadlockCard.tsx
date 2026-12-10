import { useEffect, useState } from "react";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { createPortal } from "react-dom";
import { AgentsInfoTip } from "./AgentsInfoTip.js";
import { Button } from "../Button.js";
import type { WaitEdge } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { findWaitCycle } from "./deadlock-model.js";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useNow } from "./use-agents-inbox.js";
import { DOT, PILL_STYLE } from "./inbox-presentation.js";
import { formatAge, type ComputerInboxState } from "./inbox-model.js";
import { muted, border } from "./agent-styles.js";

const engineer = new URL("./wait-engineer.webp", import.meta.url).href;
const ops = new URL("./wait-ops.webp", import.meta.url).href;

/**
 * 80.8 Deadlock: who waits for whom, and "Break the cycle": let one agent run
 * without one of its waits, or stop an agent. A cycle that already broke says so.
 */
export function DeadlockCard({ client, cycleId, computer, onSpaceTree, onDone, actionsTarget, detectedAt, onDismiss }: {
  client: AgentsClient;
  cycleId?: string;
  computer?: ComputerInboxState;
  onSpaceTree?(): void;
  onDone?(): void;
  actionsTarget?: HTMLElement | null;
  detectedAt?: string;
  onDismiss?(): Promise<void>;
}) {
  const [cycle, setCycle] = useState<WaitEdge[] | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [stopId, setStopId] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let live = true;
    client.waitGraph.get(cycleId).then((graph) => {
      if (live) setCycle(cycleId ? (graph.edges.length ? graph.edges : null) : findWaitCycle(graph.edges));
    }, (failure: unknown) => {
      console.warn("[agents] wait graph unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setError("Wait graph unavailable");
    });
    return () => { live = false; };
  }, [client, cycleId, version]);

  function refresh() {
    setError(null);
    setCycle(undefined);
    setVersion(value => value + 1);
  }

  async function act(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await run();
      refresh();
      onDone?.();
    } catch (failure: unknown) {
      console.warn("[agents] break the cycle failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("Couldn’t update this wait");
    } finally {
      setBusy(false);
    }
  }

  const dismiss = onDismiss && <Button tone="studio" size="sm" variant="ghost" disabled={busy}
    onClick={() => void onDismiss()}>Dismiss</Button>;
  if (error) return <div role="alert" className="flex items-center gap-2 text-xs">{error}
    <Button tone="studio" variant="outline" size="sm" onClick={refresh}>Retry</Button>{dismiss}
  </div>;
  if (cycle === undefined) return <div className="text-xs" style={muted}>Reading the wait graph… {dismiss}</div>;
  if (cycle === null) return <p role="status" className="text-xs" data-testid="deadlock-cleared">This wait cycle has cleared. {dismiss}</p>;
  const primary = cycle.at(-1)!;
  const project = computer?.nodes[primary.waiter.id]?.labels.project;
  const context = project && cycle.every(edge => computer?.nodes[edge.waiter.id]?.labels.project === project)
    ? project : computer?.name;
  const raised = { ...border, background: "var(--studio-surface-base, var(--card))" };
  function party(edge: WaitEdge, index: number) {
    const node = edge.waiter.kind === "node" ? computer?.nodes[edge.waiter.id] : undefined;
    return <div key={edge.id} className="flex min-w-0 w-48 max-w-full flex-col items-center gap-1 rounded-[10px] border p-3" style={raised}>
      <img alt="" width={64} height={64} src={index % 2 === 0 ? engineer : ops} />
      <strong className="max-w-full truncate text-sm">{edge.waiter.name}</strong>
      <span className="max-w-full truncate text-xs" style={muted}>{[node?.harness, computer?.name].filter(Boolean).join(" · ")}</span>
      {edge.startedAt && <span className="rounded px-2 py-0.5 text-[11px]" style={PILL_STYLE.failed}>Waiting {formatAge(edge.startedAt, now)}</span>}
    </div>;
  }
  function direction(edge: WaitEdge, reverse = false) {
    const Arrow = reverse ? ArrowLeft : ArrowRight;
    return <span key={edge.id} aria-label={`${edge.waiter.name} waits for ${edge.target.name}`}
      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]" style={{ ...raised, color: DOT.failed }}>
      {reverse && <Arrow size={14} aria-hidden />}waits for {edge.target.name} ({remainingLease(edge, now)})
      {!reverse && <Arrow size={14} aria-hidden />}
    </span>;
  }
  const cancel = <Button tone="studio" size="sm" disabled={busy}
    onClick={() => void act(() => client.waitGraph.release(primary.id))}>Cancel {primary.waiter.name}'s wait</Button>;
  const confirming = cycle.find(edge => edge.waiter.kind === "node" && edge.waiter.id === stopId)?.waiter;
  const stop = cycle.find(edge => edge.waiter.kind === "node");
  const stopButton = stop && <Button tone="studio" variant="secondary" size="sm" disabled={busy}
    onClick={() => setStopId(stop.waiter.id)}>Stop {stop.waiter.name}</Button>;
  return <section aria-label="Deadlock" data-testid="deadlock-card" className="flex min-w-0 flex-col gap-4 text-xs">
    <div className="flex items-center gap-2"><h3 className="text-base font-semibold">Deadlock cycle</h3>
      <span className="rounded px-2 py-0.5 font-medium" style={PILL_STYLE.failed}>Deadlock</span>
      <AgentsInfoTip text="Each agent is waiting on the next agent in the cycle." />
      <span className="ml-auto text-xs" style={muted}>{[context, detectedAt && formatAge(detectedAt, now)].filter(Boolean).join(" · ")}</span></div>
    <div role="group" aria-label="Wait cycle" className="flex flex-wrap items-center justify-center gap-4 rounded-[10px] border p-5"
      style={{ background: PILL_STYLE.failed.background, borderColor: DOT.failed }}>
      {cycle.length === 2 ? <>
        {party(cycle[0]!, 0)}
        <div className="flex flex-col items-center gap-2">{direction(cycle[0]!)}{direction(cycle[1]!, true)}</div>
        {party(cycle[1]!, 1)}
      </> : cycle.map((edge, index) => <div key={edge.id} className="flex flex-wrap items-center gap-2">
        {party(edge, index)}{direction(edge)}
      </div>)}
    </div>
    <section aria-label="Active wait edges" className="rounded-lg border" style={border}>
      <h4 className="px-3 pt-3 text-xs font-medium" style={muted}>Active wait edges · {cycle.length}</h4>
      <ul className="m-0 list-none p-0">
        {cycle.map(edge => <li key={edge.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
            <span className="break-all font-mono">{edge.waiter.name} → {edge.target.name}</span>
            <span style={muted}>{edge.reason.replaceAll("_", "-")}</span>
          </div>
          <span className="font-mono" style={muted}>lease {remainingLease(edge, now)}</span>
          <Button tone="studio" variant="outline" size="sm" disabled={busy} aria-label={`Cancel wait for ${edge.waiter.name} on ${edge.target.name}`}
            onClick={() => void act(() => client.waitGraph.release(edge.id))}>Cancel wait</Button>
        </li>)}
      </ul>
    </section>
    <div role="group" aria-label="Cycle actions" className="flex flex-wrap items-center gap-2">
      {actionsTarget && createPortal(<>{cancel}{stopButton}</>, actionsTarget)}
      {cancel}
      {actionsTarget ? stopButton : cycle.filter(edge => edge.waiter.kind === "node").map(edge =>
        <Button key={edge.id} tone="studio" variant="outline" size="sm" disabled={busy}
          onClick={() => setStopId(edge.waiter.id)}>Stop {edge.waiter.name}</Button>)}
      {onSpaceTree && <Button tone="studio" variant="ghost" size="sm" onClick={onSpaceTree}>Space tree</Button>}
      <div className="ml-auto flex items-center gap-1 text-xs" style={muted}>Cancelling one wait breaks the cycle.
        <AgentsInfoTip text="The other waits remain active." /></div>
    </div>
    {confirming && <StudioDialog open title={`Stop ${confirming.name}?`} onClose={() => setStopId(null)}
      description="Stopping ends the terminal session. Its worktree and history stay."
      footer={<div className="flex justify-end gap-2">
        <Button tone="studio" variant="ghost" size="sm" onClick={() => setStopId(null)}>Cancel</Button>
        <Button tone="studio" size="sm" variant="destructive" onClick={() => {
          setStopId(null);
          void act(() => client.sessions.stop(confirming.id));
        }}>Stop agent</Button>
      </div>} />}
  </section>;
}

function remainingLease(edge: WaitEdge, now: number): string {
  const expires = Date.parse(edge.leaseExpiresAt);
  return Number.isFinite(expires) ? `${Math.max(0, Math.ceil((expires - now) / 1000))}s` : "unavailable";
}
