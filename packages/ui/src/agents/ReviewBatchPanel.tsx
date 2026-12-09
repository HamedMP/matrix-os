import { useEffect, useMemo, useState } from "react";
import type { ReviewBatch, ReviewComment } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { commentLocation, reviewFooter } from "./review-model.js";
import { muted, border } from "./agent-styles.js";

const green = "var(--studio-tint-text-done, #16A34A)";
const POLL_MS = 10_000;

function CommentRow({ comment }: { comment: ReviewComment }) {
  const done = comment.addressedCommit !== null;
  return <li className="flex items-start gap-2 py-1.5">
    <span aria-label={done ? "Addressed" : "Open"} className="mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border"
      style={done ? { borderColor: green, color: green } : border}>{done ? "✓" : ""}</span>
    <div className="min-w-0">
      <p className="truncate font-mono text-[11px]" style={muted}>{commentLocation(comment)}</p>
      <p>{comment.body}</p>
    </div>
  </li>;
}

/**
 * 3h.4 review batch (BRD-2): the comments collected from a diff, which are addressed,
 * and Send to the chosen agents. Mounted by the diff surfaces (WS-5/WS-9).
 */
export function ReviewBatchPanel({ client, batchId, agents, onClose }: {
  client: AgentsClient;
  batchId: string;
  agents: ReadonlyArray<{ nodeId: string; name: string }>;
  onClose(): void;
}) {
  const [batch, setBatch] = useState<ReviewBatch | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    client.reviewBatches.get(batchId).then((value) => { if (live) setBatch(value); }, (failure: unknown) => {
      console.warn("[agents] review batch unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setError("This review batch is unavailable right now");
    });
    return () => { live = false; };
  }, [client, batchId, tick]);

  // While agents work on a sent batch, refresh what they addressed.
  const waiting = batch?.state === "sent" && batch.counts.addressed < batch.counts.total;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setTick((n) => n + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting]);

  async function send() {
    if (!batch || chosen.length === 0) return;
    setSending(true);
    try {
      setBatch(await client.reviewBatches.send(batch.id, chosen));
      setError(null);
    } catch (failure: unknown) {
      console.warn("[agents] review batch send failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("The batch could not be sent · Try again");
    } finally {
      setSending(false);
    }
  }

  const toggle = (nodeId: string) => setChosen((current) => (current.includes(nodeId) ? current.filter((id) => id !== nodeId) : [...current, nodeId]));
  const chosenSet = useMemo(() => new Set(chosen), [chosen]);
  const delivered = batch?.recipients.filter((r) => r.state === "delivered").map((r) => r.name) ?? [];
  return <section aria-label="Review batch" className="flex w-full max-w-md flex-col gap-2 rounded-xl border p-3 text-xs" style={border}>
    <div className="flex items-center gap-2">
      <p className="font-medium">Review batch</p>
      {batch ? <span className="rounded px-1.5" style={{ background: "var(--studio-surface-sunken, var(--bg-sunken, var(--muted)))" }}>{batch.comments.length} comments</span> : null}
      <button type="button" aria-label="Close" className="ml-auto" onClick={onClose}>×</button>
    </div>
    {error && !batch ? <p role="alert">{error}</p> : null}
    {batch ? <>
      <ul className="flex flex-col">{batch.comments.map((comment) => <CommentRow key={comment.id} comment={comment} />)}</ul>
      <div className="flex flex-wrap items-center gap-1.5 border-t pt-2" style={border}>
        <span style={muted}>Send to</span>
        {agents.map((agent) => <button key={agent.nodeId} type="button" aria-pressed={chosenSet.has(agent.nodeId)} onClick={() => toggle(agent.nodeId)}
          className="rounded-full border px-2 py-0.5" style={{ ...border, ...(chosenSet.has(agent.nodeId) ? { background: "var(--studio-surface-sunken, var(--bg-sunken, var(--muted)))" } : {}) }}>{agent.name}</button>)}
        <button type="button" disabled={sending || chosen.length === 0} className="ml-auto rounded-md px-2.5 py-1 font-medium disabled:opacity-50"
          style={{ background: "var(--studio-action-primary, var(--text-primary, var(--foreground)))", color: "var(--studio-action-primary-fg, var(--bg-surface, var(--background)))" }} onClick={() => { void send(); }}>Send batch</button>
      </div>
      {delivered.length ? <p role="status" style={muted}>Sent to {delivered.join(", ")}</p> : null}
      <p style={{ color: batch.counts.addressed > 0 ? green : undefined }}>{reviewFooter(batch)}</p>
      {error ? <p role="alert">{error}</p> : null}
    </> : null}
  </section>;
}
