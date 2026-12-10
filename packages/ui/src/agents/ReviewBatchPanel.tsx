import { useEffect, useMemo, useState } from "react";
import type { ReviewBatch, ReviewComment } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { commentLocation, reviewFooter } from "./review-model.js";
import { Check, X } from "lucide-react";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import "./agents-page.css";
const POLL_MS = 10_000;

function latestBatch(current: ReviewBatch | null, incoming: ReviewBatch, batchId: string): ReviewBatch | null {
  if (incoming.id !== batchId) return current;
  if (current && incoming.revision < current.revision) return current;
  // Marking a comment addressed can advance progress without changing the batch revision.
  if (current && incoming.revision === current.revision && incoming.counts.addressed < current.counts.addressed) return current;
  return incoming;
}

function CommentRow({ comment }: { comment: ReviewComment }) {
  const done = comment.addressedCommit !== null;
  return <li className="agents-review-comment">
    <span aria-label={done ? "Addressed" : "Open"} role="img" className="agents-review-state" data-done={done ? "true" : undefined}>
      {done ? <Check aria-hidden size={14} strokeWidth={2} /> : null}
    </span>
    <span className="agents-review-text">
      <span className="agents-review-where">{commentLocation(comment)}</span>
      <span className="agents-review-body">{comment.body}</span>
    </span>
  </li>;
}

/**
 * 3h.4 review batch (BRD-2, Figma `3095:50701`): the comments collected from a diff, which are addressed,
 * and Send to the chosen agents. Mounted by the diff surfaces (source control, Markdown review).
 */
interface ReviewBatchPanelProps {
  client: AgentsClient;
  batchId: string;
  /** Agents the batch can go to; `harness` shows their mark. */
  agents: ReadonlyArray<{ nodeId: string; name: string; harness?: string | null }>;
  onClose(): void;
  /** Bump when the host adds comments, so the panel re-reads the batch and keeps the chosen agents. */
  revision?: number;
}

export function ReviewBatchPanel(props: ReviewBatchPanelProps) {
  return <ReviewBatchContent key={props.batchId} {...props} />;
}

function ReviewBatchContent({ client, batchId, agents, onClose, revision = 0 }: ReviewBatchPanelProps) {
  const [batch, setBatch] = useState<ReviewBatch | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    client.reviewBatches.get(batchId).then((value) => {
      if (live) setBatch((current) => latestBatch(current, value, batchId));
    }, (failure: unknown) => {
      console.warn("[agents] review batch unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setError("This review batch is unavailable right now");
    });
    return () => { live = false; };
  }, [client, batchId, tick, revision]);

  // While agents work on a sent batch, refresh what they addressed.
  const waiting = batch?.state === "sent" && batch.counts.addressed < batch.counts.total;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setTick((n) => n + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting]);

  const chosenSet = useMemo(() => new Set(chosen), [chosen]);
  const selectedRecipients = agents.filter((agent) => chosenSet.has(agent.nodeId)).map((agent) => agent.nodeId);

  async function send() {
    if (!batch || sending || selectedRecipients.length === 0) return;
    setSending(true);
    try {
      const sent = await client.reviewBatches.send(batch.id, selectedRecipients);
      const failedIds = new Set(sent.recipients.filter((recipient) => recipient.state === "failed").map((recipient) => recipient.nodeId));
      setBatch((current) => latestBatch(current, sent, batchId));
      setChosen(selectedRecipients.filter((nodeId) => failedIds.has(nodeId)));
      setError(null);
    } catch (failure: unknown) {
      console.warn("[agents] review batch send failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("The batch could not be sent · Try again");
    } finally {
      setSending(false);
    }
  }

  const toggle = (nodeId: string) => setChosen((current) => (current.includes(nodeId) ? current.filter((id) => id !== nodeId) : [...current, nodeId]));
  const delivered = batch?.recipients.filter((r) => r.state === "delivered").map((r) => r.name) ?? [];
  const failed = batch?.recipients.filter((r) => r.state === "failed").map((r) => r.name) ?? [];
  return <section aria-label="Review batch" className="agents-review">
    <header className="agents-review-head">
      <h3>Review batch</h3>
      {batch ? <Pill tone="info">{batch.comments.length} {batch.comments.length === 1 ? "comment" : "comments"}</Pill> : null}
      <IconButton icon={X} label="Close" className="agents-review-close" onClick={onClose} />
    </header>
    {error && !batch ? <p role="alert" className="agents-review-error">{error}</p> : null}
    {batch ? <>
      <ul className="agents-review-comments">{batch.comments.map((comment) => <CommentRow key={comment.id} comment={comment} />)}</ul>
      <div className="agents-review-send">
        <span className="agents-review-label">Send to</span>
        {agents.map((agent) => <button key={agent.nodeId} type="button" disabled={sending} aria-pressed={chosenSet.has(agent.nodeId)} onClick={() => toggle(agent.nodeId)}
          aria-label={agent.name} className="agents-review-agent">
          {agent.harness && isAgentMarkKind(agent.harness) ? <span aria-hidden><AgentMark agent={agent.harness} /></span> : null}{agent.name}
        </button>)}
        <Button tone="studio" size="sm" className="agents-review-submit" disabled={sending || selectedRecipients.length === 0} onClick={() => { void send(); }}>Send batch</Button>
      </div>
      {delivered.length ? <p role="status" className="agents-review-note">Sent to {delivered.join(", ")}</p> : null}
      <p className="agents-review-footer" data-addressed={batch.counts.addressed > 0 ? "true" : undefined}>{reviewFooter(batch)}</p>
      {failed.length ? <p role="alert" className="agents-review-error">Couldn’t send to {failed.join(", ")}</p> : null}
      {error ? <p role="alert" className="agents-review-error">{error}</p> : null}
    </> : null}
  </section>;
}
