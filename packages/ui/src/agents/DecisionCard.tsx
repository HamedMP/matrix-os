import { useEffect, useState, type CSSProperties } from "react";
import type { DecisionGate } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { randomRequestId } from "./request-id.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };

function DecisionState({ gate }: { gate: DecisionGate }) {
  if (gate.state === "expired") return <p role="status" style={muted}>Expired: nobody picked in time</p>;
  return <p role="status" className="font-medium">You picked: {gate.choice === null ? "—" : gate.options[gate.choice]}</p>;
}

/**
 * 13.6 decision gate (ORC-3): the question an agent asked, and one button per option.
 * One pick is sent (the buttons lock while it is in flight); the agent gets it once.
 */
export function DecisionCard({ client, decisionId }: { client: AgentsClient; decisionId: string }) {
  const [gate, setGate] = useState<DecisionGate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let live = true;
    client.decisions.get(decisionId).then((value) => { if (live) setGate(value); }, (failure: unknown) => {
      console.warn("[agents] decision unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setError("This decision is unavailable right now");
    });
    return () => { live = false; };
  }, [client, decisionId]);

  async function pick(optionIndex: number) {
    if (!gate || sending) return;
    setSending(true);
    try {
      setGate(await client.decisions.choose(gate.id, { optionIndex, revision: gate.revision, clientRequestId: randomRequestId() }));
      setError(null);
    } catch (failure: unknown) {
      console.warn("[agents] decision pick failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("That did not go through · it may already be answered");
    } finally {
      setSending(false);
    }
  }

  if (error && !gate) return <p role="alert" className="text-xs">{error}</p>;
  if (!gate) return <p className="text-xs" style={muted}>Reading the decision…</p>;
  return <section aria-label="Decision" data-testid="decision-card" className="flex flex-col gap-2 rounded-lg border p-3 text-xs" style={border}>
    <p className="font-medium">{gate.question}</p>
    {gate.state === "open"
      ? <div className="flex flex-wrap gap-1.5">
        {gate.options.map((option, index) => <button key={option} type="button" disabled={sending} className="rounded-md border px-2 py-0.5 disabled:opacity-50" style={border}
          onClick={() => { void pick(index); }}>{option}</button>)}
      </div>
      : <DecisionState gate={gate} />}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
