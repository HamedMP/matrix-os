import { useEffect, useState, type CSSProperties } from "react";
import type { WaitEdge } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { findWaitCycle } from "./deadlock-model.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };

/**
 * 80.8 Deadlock: who waits for whom, and "Break the cycle": let one agent run
 * without one of its waits, or stop an agent. A cycle that already broke says so.
 */
export function DeadlockCard({ client, onDone }: { client: AgentsClient; onDone?(): void }) {
  const [cycle, setCycle] = useState<WaitEdge[] | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let live = true;
    client.waitGraph.get().then((graph) => { if (live) setCycle(findWaitCycle(graph.edges)); }, (failure: unknown) => {
      console.warn("[agents] wait graph unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setError("Wait graph unavailable · Retry");
    });
    return () => { live = false; };
  }, [client, version]);

  async function act(run: () => Promise<void>) {
    try {
      await run();
      setVersion((value) => value + 1);
      onDone?.();
    } catch (failure: unknown) {
      console.warn("[agents] break the cycle failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("That did not work · Retry");
    }
  }

  if (error) return <p role="alert" className="text-xs">{error}</p>;
  if (cycle === undefined) return <p className="text-xs" style={muted}>Reading the wait graph…</p>;
  if (cycle === null) return <p role="status" className="text-xs" data-testid="deadlock-cleared">The cycle is broken: nobody is waiting on each other now.</p>;
  return <section aria-label="Deadlock" data-testid="deadlock-card" className="flex flex-col gap-2 rounded-lg border p-3 text-xs" style={{ ...border, background: "rgba(220, 38, 38, 0.06)" }}>
    <p className="font-medium" style={{ color: "#B91C1C" }}>Deadlock: {cycle.length} agents are waiting on each other</p>
    <ol className="flex flex-col gap-1">
      {cycle.map((edge) => <li key={edge.id}><span className="font-medium">{edge.waiter.name}</span> <span style={muted}>waits for</span> <span className="font-medium">{edge.target.name}</span></li>)}
    </ol>
    <p className="mt-1 font-medium">Break the cycle</p>
    <ul className="flex flex-col gap-1.5">
      {cycle.map((edge) => <li key={`release-${edge.id}`} className="flex items-center gap-2">
        <span className="flex-1">Let {edge.waiter.name} run without {edge.target.name}</span>
        <button type="button" className="rounded-md px-2 py-0.5 font-medium" style={{ background: "var(--text-primary, var(--foreground))", color: "var(--bg-surface, var(--background))" }}
          onClick={() => { void act(() => client.waitGraph.release(edge.id)); }}>Unblock</button>
      </li>)}
      {cycle.filter((edge) => edge.waiter.kind === "node").map((edge) => <li key={`stop-${edge.id}`} className="flex items-center gap-2">
        <span className="flex-1">Stop {edge.waiter.name} <span style={muted}>(its work so far stays)</span></span>
        <button type="button" className="rounded-md border px-2 py-0.5" style={border} onClick={() => { void act(() => client.sessions.stop(edge.waiter.id)); }}>Stop</button>
      </li>)}
    </ul>
  </section>;
}
