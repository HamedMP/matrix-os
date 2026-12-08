import { useState, type CSSProperties } from "react";
import type { AgentsClient } from "./agents-client.js";
import { broadcastProblems, broadcastSummary, groupTargets, resendable, type BroadcastResult, type BroadcastTarget } from "./broadcast-model.js";
import { randomRequestId } from "./request-id.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };

function Outcome({ results, sending, onSendAgain }: { results: BroadcastResult[]; sending: boolean; onSendAgain(): void }) {
  const problems = broadcastProblems(results);
  const again = results.reduce((count, result) => count + resendable(result).length, 0);
  return <div role="status" className="flex flex-col gap-1">
    <p className="font-medium">{broadcastSummary(results)}</p>
    {problems.length ? <ul className="flex flex-col" style={muted}>{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul> : null}
    {again > 0 ? <button type="button" disabled={sending} className="self-start rounded-md border px-2 py-0.5 disabled:opacity-50" style={border} onClick={onSendAgain}>Send again to {again}</button> : null}
  </div>;
}

/**
 * 3c.6 broadcast (BRD-1): one note to the selected agents (at most 20). Shows each
 * agent's outcome; Send again reaches only the ones that failed or may not have it.
 */
export function BroadcastComposer({ targets, clientFor, onClose }: {
  targets: readonly BroadcastTarget[];
  clientFor(computerId: string): AgentsClient | null;
  onClose(): void;
}) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<BroadcastResult[] | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(work: () => Promise<BroadcastResult[]>) {
    setSending(true);
    try {
      setResults(await work());
      setError(null);
    } catch (failure: unknown) {
      console.warn("[agents] broadcast failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("The note could not be sent · Try again");
    } finally {
      setSending(false);
    }
  }

  function send() {
    void run(() => Promise.all([...groupTargets(targets)].map(async ([computerId, nodeIds]) => {
      const client = clientFor(computerId);
      if (!client) throw new Error("computer_unavailable");
      return { computerId, broadcast: await client.broadcasts.send({ nodeIds, text: text.trim(), clientRequestId: randomRequestId() }) };
    })));
  }

  function sendAgain() {
    if (!results) return;
    void run(() => Promise.all(results.map(async (result) => {
      const nodeIds = resendable(result);
      const client = clientFor(result.computerId);
      if (!nodeIds.length || !client) return result;
      return { computerId: result.computerId, broadcast: await client.broadcasts.sendAgain(result.broadcast.id, nodeIds) };
    })));
  }

  const count = targets.length;
  return <section aria-label="Send to several agents" className="mx-3 flex flex-col gap-2 rounded-xl border p-3 text-xs" style={border}>
    <div className="flex items-center gap-2">
      <p className="flex-1 font-medium">{count === 0 ? "Pick agents below" : `${count} agent${count === 1 ? "" : "s"} selected`}</p>
      <button type="button" className="underline" style={muted} onClick={onClose}>Done</button>
    </div>
    {results ? <Outcome results={results} sending={sending} onSendAgain={sendAgain} /> : <>
      <textarea aria-label="Note to the selected agents" value={text} maxLength={2000} rows={3} onChange={(event) => setText(event.target.value)}
        className="rounded-md border p-2" style={border} placeholder="Each agent gets this in its own terminal, marked as from you" />
      <button type="button" disabled={sending || count === 0 || !text.trim()} className="self-start rounded-md px-2.5 py-1 font-medium disabled:opacity-50"
        style={{ background: "var(--text-primary, var(--foreground))", color: "var(--bg-surface, var(--background))" }} onClick={send}>
        Send to {count} agent{count === 1 ? "" : "s"}
      </button>
    </>}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
