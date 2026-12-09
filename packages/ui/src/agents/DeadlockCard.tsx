import { useEffect, useState } from "react";
import { Button } from "../Button.js";
import type { WaitEdge } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { findWaitCycle } from "./deadlock-model.js";
import { ArrowRight } from "lucide-react";
import { useNow } from "./use-agents-inbox.js";
import { DOT, PILL_STYLE } from "./inbox-presentation.js";
import { muted, border } from "./agent-styles.js";

const engineer = new URL("./wait-engineer.webp", import.meta.url).href;
const ops = new URL("./wait-ops.webp", import.meta.url).href;

/**
 * 80.8 Deadlock: who waits for whom, and "Break the cycle": let one agent run
 * without one of its waits, or stop an agent. A cycle that already broke says so.
 */
export function DeadlockCard({ client, cycleId, onDone }: { client: AgentsClient; cycleId?: string; onDone?(): void }) {
  const [cycle, setCycle] = useState<WaitEdge[] | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const now = useNow();
  const [busy, setBusy] = useState(false);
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

  if (error) return <div role="alert" className="flex items-center gap-2 text-xs">{error}
    <Button tone="studio" variant="outline" size="sm" onClick={refresh}>Retry</Button>
  </div>;
  if (cycle === undefined) return <p className="text-xs" style={muted}>Reading the wait graph…</p>;
  if (cycle === null) return <p role="status" className="text-xs" data-testid="deadlock-cleared">This wait cycle has cleared.</p>;
  return <section aria-label="Deadlock" data-testid="deadlock-card" className="flex min-w-0 flex-col gap-4 rounded-[10px] border p-5 text-xs"
    style={{ ...border, background: "var(--studio-surface-raised, var(--card))" }}>
    <h3 className="text-sm font-semibold">Deadlock cycle</h3>
    <div className="flex flex-wrap items-center justify-center gap-4 rounded-[10px] border p-5"
      style={{ ...PILL_STYLE.failed, borderColor: DOT.failed }}>
      {cycle.map((edge, index) => <div key={edge.id} className="flex min-w-0 items-center gap-3">
        <div className="flex min-w-0 flex-col items-center gap-1">
          <img alt="" width={56} height={56} src={index % 2 === 0 ? engineer : ops} />
          <span className="max-w-40 truncate font-semibold">{edge.waiter.name}</span>
        </div>
        {cycle.length > 1 && <ArrowRight size={16} aria-label={`waits for ${edge.target.name}`} />}
      </div>)}
    </div>
    <h4 className="text-[13px] font-semibold">Active wait edges · {cycle.length}</h4>
    <ul className="divide-y rounded-lg border" style={border}>
      {cycle.map(edge => {
        const seconds = Math.max(0, Math.ceil((Date.parse(edge.leaseExpiresAt) - now) / 1000));
        return <li key={edge.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="font-medium">{edge.waiter.name} → {edge.target.name}</p>
            <p style={muted}>{edge.reason.replaceAll("_", " ")}{Number.isFinite(seconds) && ` · Lease ${seconds}s`}</p>
          </div>
          <Button tone="studio" variant="outline" size="sm" disabled={busy} aria-label={`Cancel wait for ${edge.waiter.name} on ${edge.target.name}`}
            onClick={() => void act(() => client.waitGraph.release(edge.id))}>Cancel wait</Button>
        </li>;
      })}
    </ul>
    <div className="flex flex-wrap gap-2">
      {cycle.filter(edge => edge.waiter.kind === "node").map(edge =>
        <Button key={edge.id} tone="studio" variant="outline" size="sm" disabled={busy}
          onClick={() => void act(() => client.sessions.stop(edge.waiter.id))}>Stop {edge.waiter.name}</Button>)}
    </div>
  </section>;
}
