import { useEffect, useState, type CSSProperties } from "react";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { formatAge } from "./inbox-model.js";
import { childStrip, finishedChipText, nodeAttention, type NodeAttention } from "./nodes-model.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };
const DOT: Record<NodeAttention, string> = { needs_you: "#EA580C", working: "#2563EB", failed: "#DC2626", done: "#16A34A", idle: "#9CA3AF" };
const STATUS: Record<NodeAttention, string> = { needs_you: "needs you", working: "working", failed: "failed", done: "done", idle: "idle" };
const UNDO_MS = 5_000;
/** Status older than this is marked stale (LIV-1). */
const STALE_MS = 60_000;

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
  return <div className="flex flex-col gap-1.5" data-testid="child-strip" aria-label={`Children · ${childNodes.length} (${model.breakdown})`}>
    <div className="flex flex-wrap gap-1.5">
      {model.cards.map((child) => <ChildCard key={child.id} child={child} now={now} computerName={computerName} onOpen={() => onOpen(child)} onSend={(text) => onSend(child, text)} />)}
      {model.overflow > 0 ? <span className="self-center rounded-md border px-2 py-1 text-xs" style={border}>+{model.overflow}</span> : null}
    </div>
    {model.finished.length > 0 ? <button type="button" data-testid="finished-chip" className="self-start rounded-full border px-2.5 py-0.5 text-[11px]" style={border}
      title="Clear finished children" onClick={() => {
        const ids = model.finished.map((child) => child.id);
        setCleared((current) => new Set([...current, ...ids]));
        setPendingClear(ids);
      }}>✓ {finishedChipText(model.finished)}</button> : null}
    {pendingClear ? <p role="status" className="text-[11px]" style={muted}>Cleared · <button type="button" className="underline" onClick={() => {
      const undone = new Set(pendingClear);
      setCleared((current) => new Set([...current].filter((id) => !undone.has(id))));
      setPendingClear(null);
    }}>Undo</button></p> : null}
  </div>;
}

function ChildCard({ child, now, computerName, onOpen, onSend }: { child: AgentNode; now: number; computerName: string; onOpen(): void; onSend(text: string): Promise<void> }) {
  const attention = nodeAttention(child);
  const stale = now - Date.parse(child.lastProgressAt) > STALE_MS && attention !== "done";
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
  return <div data-testid="child-card" className="flex w-[200px] flex-col gap-1 rounded-lg border p-2 text-xs" style={{ ...border, ...(attention === "needs_you" ? { borderColor: DOT.needs_you } : {}) }}>
    <button type="button" className="flex items-center gap-1.5 text-left" onClick={onOpen}>
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ background: DOT[attention], opacity: stale ? 0.4 : 1 }} />
      <span className="min-w-0 flex-1 truncate font-medium">{child.name}</span>
      <span style={muted}>{STATUS[attention]} · {formatAge(child.lastProgressAt, now)}{stale ? " · stale" : ""}</span>
    </button>
    <p className="truncate" style={muted}>{[child.harness, computerName].filter(Boolean).join(" · ")}{labels.length ? ` · ${labels.map(([key, value]) => (value ? `${key}=${value}` : key)).join(" ")}` : ""}</p>
    {child.statusMessage ? <p className="line-clamp-2">{child.statusMessage}</p> : null}
    {composing ? <form className="flex gap-1" onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <input autoFocus value={draft} onChange={(event) => setDraft(event.target.value)} aria-label={`Send to ${child.name}`} maxLength={4_000}
        className="min-w-0 flex-1 rounded border px-1.5 py-0.5" style={border} />
      <button type="submit" className="rounded border px-1.5" style={border}>Send</button>
    </form> : <button type="button" className="self-start text-[11px] underline" style={muted} onClick={() => setComposing(true)}>Send to…</button>}
    {note ? <p role="status" className="text-[11px]" style={muted}>{note}</p> : null}
  </div>;
}
