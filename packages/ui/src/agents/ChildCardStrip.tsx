import { useEffect, useState } from "react";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { formatAge } from "./inbox-model.js";
import { childStrip, finishedChipText, isStaleProgress, nodeAttention, type NodeAttention } from "./nodes-model.js";
import { attentionDot } from "./agent-styles.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import "./child-strip.css";

const STATUS: Record<NodeAttention, string> = { needs_you: "needs you", working: "working", failed: "failed", done: "done", idle: "idle" };
const UNDO_MS = 5_000;

/**
 * 80.3 child cards: a live strip under the parent (status dot with its age, name,
 * labels, where it runs), six at most then "+N"; finished children fold into one chip.
 * Zero children renders nothing.
 */
export function ChildCardStrip({ childNodes, now, computerName, onOpen, onSend }: {
  childNodes: readonly AgentNode[];
  now: number;
  computerName: string;
  onOpen(node: AgentNode): void;
  onSend(node: AgentNode, text: string): Promise<void>;
}) {
  const [cleared, setCleared] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingClear, setPendingClear] = useState<string[] | null>(null);
  const model = childStrip(childNodes, cleared);

  useEffect(() => {
    if (!pendingClear) return;
    const timer = setTimeout(() => setPendingClear(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [pendingClear]);

  if (childNodes.length === 0) return null;
  const [finishedHead, ...finishedDetail] = finishedChipText(model.finished).split(" · ");
  return <div className="ag-children" data-testid="child-strip" aria-label={`Children · ${childNodes.length} (${model.breakdown})`}>
    <p className="ag-children-head"><span className="ag-children-title">Children · {childNodes.length}</span><span>{model.breakdown}</span></p>
    <div className="ag-children-row">
      {model.cards.map((child) => <ChildCard key={child.id} child={child} now={now} computerName={computerName} onOpen={() => onOpen(child)} onSend={(text) => onSend(child, text)} />)}
      {model.overflow > 0 ? <span className="ag-child-more">+{model.overflow}</span> : null}
      {model.finished.length > 0 ? <button type="button" data-testid="finished-chip" className="ag-child-finished"
        title="Clear finished children" aria-label={`✓ ${finishedChipText(model.finished)}`} onClick={() => {
          const ids = model.finished.map((child) => child.id);
          setCleared((current) => new Set([...current, ...ids]));
          setPendingClear(ids);
        }}><span className="ag-child-finished-head">✓ {finishedHead}</span>{finishedDetail.length ? <span className="ag-child-finished-detail">{finishedDetail.join(" · ")}</span> : null}</button> : null}
    </div>
    {pendingClear ? <p role="status" className="ag-children-note">Cleared · <button type="button" className="ag-children-link" onClick={() => {
      const undone = new Set(pendingClear);
      setCleared((current) => new Set([...current].filter((id) => !undone.has(id))));
      setPendingClear(null);
    }}>Undo</button></p> : null}
  </div>;
}

function ChildCard({ child, now, computerName, onOpen, onSend }: { child: AgentNode; now: number; computerName: string; onOpen(): void; onSend(text: string): Promise<void> }) {
  const attention = nodeAttention(child);
  const stale = isStaleProgress(child.lastProgressAt, now) && attention !== "done";
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const labels = Object.entries(child.labels).slice(0, 3);
  async function submit() {
    const text = draft.trim();
    if (!text) return;
    try {
      await onSend(text);
      setDraft("");
      setComposing(false);
      setNote("Sent");
    } catch (error: unknown) {
      console.warn("[agents] send to child failed:", error instanceof Error ? error.name : "unknown_error");
      setNote("Not sent · Retry");
    }
  }
  // Figma 80.3: a `Studio/Terminal card` per child (status and name, harness · where · labels, last line).
  return <div data-testid="child-card" className="ag-child" data-attention={attention}>
    <button type="button" className="ag-child-open" title={`${child.name} on ${computerName}`} onClick={onOpen}>
      <span aria-hidden="true" className="ag-child-dot" style={{ background: attentionDot[attention], opacity: stale ? 0.4 : 1 }} />
      <span className="ag-child-name">{child.name}</span>
      <span className="ag-child-state">{STATUS[attention]} · {formatAge(child.lastProgressAt, now)}{stale ? " · stale" : ""}</span>
    </button>
    <p className="ag-child-source">
      {child.harness && isAgentMarkKind(child.harness) ? <AgentMark agent={child.harness} /> : null}
      <span>{[child.harness, child.placement.replace("_", " ")].filter(Boolean).join(" · ")}{labels.length ? ` · ${labels.map(([key, value]) => (value ? `${key}=${value}` : key)).join(" ")}` : ""}</span>
    </p>
    {child.statusMessage ? <p className="ag-child-line">{attention === "needs_you" ? "? " : "› "}{child.statusMessage}</p> : null}
    {composing ? <form className="ag-child-send" onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <input autoFocus value={draft} onChange={(event) => setDraft(event.target.value)} aria-label={`Send to ${child.name}`} maxLength={4_000} className="st-input" />
      <button type="submit" className="st-btn" data-variant="secondary" data-size="sm">Send</button>
    </form> : <button type="button" className="ag-children-link ag-child-send-open" onClick={() => setComposing(true)}>Send to…</button>}
    {note ? <p role="status" className="ag-children-note">{note}</p> : null}
  </div>;
}
