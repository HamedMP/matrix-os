import { useState } from "react";
import type { AgentsClient } from "./agents-client.js";
import { broadcastProblems, broadcastSummary, groupTargets, resendable, type BroadcastResult, type BroadcastTarget } from "./broadcast-model.js";
import { randomRequestId } from "./request-id.js";
import { ArrowUp, X } from "lucide-react";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import "./agents-page.css";

function Outcome({ results, sending, onSendAgain }: { results: BroadcastResult[]; sending: boolean; onSendAgain(): void }) {
  const problems = broadcastProblems(results);
  const again = results.reduce((count, result) => count + resendable(result).length, 0);
  return <div role="status" className="agents-broadcast-outcome">
    <p className="agents-broadcast-summary">{broadcastSummary(results)}</p>
    {problems.length ? <ul>{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul> : null}
    {again > 0 ? <Button tone="studio" size="sm" variant="outline" disabled={sending} onClick={onSendAgain}>Send again to {again}</Button> : null}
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
  const canSend = !sending && count > 0 && Boolean(text.trim());
  // Figma 3c.6: a floating bar at the bottom of the page while agents are picked.
  return <section aria-label="Send to several agents" className="agents-broadcast" onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}>
    <Pill tone="info">{count === 0 ? "Pick agents" : `${count} selected`}</Pill>
    {results ? <Outcome results={results} sending={sending} onSendAgain={sendAgain} /> : <>
      <input aria-label="Note to the selected agents" value={text} maxLength={2000} autoFocus className="agents-broadcast-input"
        placeholder="Each agent gets this in its own terminal, marked as from you" onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && canSend) { event.preventDefault(); send(); } }} />
      <Button tone="studio" size="sm" disabled={!canSend} onClick={send}>
        <ArrowUp aria-hidden size={13} />Send to {count} agent{count === 1 ? "" : "s"}
      </Button>
    </>}
    {error ? <p role="alert" className="agents-broadcast-error">{error}</p> : null}
    <IconButton icon={X} label={results ? "Done" : "Cancel"} onClick={onClose} />
  </section>;
}
