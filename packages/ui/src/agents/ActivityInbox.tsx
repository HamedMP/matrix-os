import { useMemo, useState, type CSSProperties } from "react";
import { inboxFilterOf, type InboxFilter } from "@matrix-os/contracts/agents-orchestration";
import { inboxRows, summarizeInbox } from "./inbox-model.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { InboxCard } from "./InboxRow.js";
import { InboxEmpty } from "./InboxEmpty.js";
import { approvalFor, useInboxActions, type InboxOpenHandler } from "./inbox-actions.js";
import { useAgentsInbox, useNow } from "./use-agents-inbox.js";

const FILTERS: ReadonlyArray<{ id: InboxFilter; label: string }> = [
  { id: "all", label: "All" }, { id: "agents", label: "Agents" }, { id: "rabbits", label: "Rabbits" }, { id: "computers", label: "Computers" },
];
const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };

export function UndoBar({ pending, notice, onUndo }: { pending: { label: string } | null; notice: string | null; onUndo(): void }) {
  if (!pending && !notice) return null;
  return <div role="status" aria-live="polite" className="pointer-events-auto absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-lg border px-3 py-2 text-xs shadow-sm"
    style={{ ...border, background: "var(--bg-surface, var(--card))" }}>
    <span>{pending ? pending.label : notice}</span>
    {pending ? <button type="button" className="font-semibold underline" onClick={onUndo}>Undo</button> : null}
  </div>;
}

/** 34.4 Activity inbox: one place for everything that needs you, across agents, rabbits and computers. */
export function ActivityInbox({ store, onOpen, device, singleComputer = true }: {
  store: AgentsInboxStore;
  onOpen: InboxOpenHandler;
  device: string;
  /** Until WS-3's multi-computer store lands, this inbox covers this computer only and says so. */
  singleComputer?: boolean;
}) {
  const computers = useAgentsInbox(store);
  const now = useNow();
  const [filter, setFilter] = useState<InboxFilter>("all");
  const rows = useMemo(() => inboxRows(computers), [computers]);
  const counts = useMemo(() => {
    const result: Record<InboxFilter, number> = { all: rows.length, agents: 0, rabbits: 0, computers: 0 };
    for (const row of rows) result[inboxFilterOf(row.item.source)] += 1;
    return result;
  }, [rows]);
  const visible = filter === "all" ? rows : rows.filter((row) => inboxFilterOf(row.item.source) === filter);
  const summary = summarizeInbox(computers);
  const actions = useInboxActions(store, onOpen);
  const offline = computers.some((computer) => computer.connection === "offline");
  const reconnecting = !offline && computers.some((computer) => computer.connection === "reconnecting");

  return <section aria-label="Activity inbox" className="relative flex h-full min-h-0 flex-col">
    <header className="flex items-baseline gap-2 border-b px-4 py-3" style={border}>
      <h2 className="text-sm font-semibold">Activity inbox</h2>
      <p className="text-xs" style={muted}>{singleComputer ? "This computer only" : "Agents, rabbits and computers in one place"}</p>
      {reconnecting ? <span className="ml-auto text-xs" style={muted}>Reconnecting…</span> : null}
      {offline ? <span className="ml-auto text-xs" style={muted}>Offline · showing saved items</span> : null}
    </header>
    <div className="flex items-center gap-4 border-b px-4" style={border} role="tablist" aria-label="Filter">
      {FILTERS.map((entry) => <button key={entry.id} type="button" role="tab" aria-selected={filter === entry.id}
        onClick={() => setFilter(entry.id)} className="border-b-2 py-2 text-xs font-medium"
        style={{ borderColor: filter === entry.id ? "var(--text-primary, var(--foreground))" : "transparent", ...(filter === entry.id ? {} : muted) }}>
        {entry.label} · {counts[entry.id]}
      </button>)}
      <button type="button" className="ml-auto py-2 text-xs font-medium" disabled={rows.every((row) => row.item.readAt)}
        onClick={() => { void store.markAllRead(device); }}>Mark all read</button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto">
      {visible.length > 0
        ? <ul aria-label="Inbox items">{visible.map((row) => <li key={row.item.id}><InboxCard row={row} now={now} onAction={(type) => { void actions.run(row, type); }}
          approval={approvalFor(store, row, device)} /></li>)}</ul>
        : rows.length > 0
          ? <p className="p-8 text-center text-xs" style={muted}>Nothing in this filter.</p>
          : <InboxEmpty summary={summary} onRetry={() => store.retry()} />}
      {summary.kind === "items" && summary.unreachable.length > 0
        ? <p className="p-3 text-center text-xs" style={muted}>{summary.unreachable.join(", ")} unreachable · <button type="button" className="underline" onClick={() => store.retry()}>Retry</button></p>
        : null}
    </div>
    <UndoBar pending={actions.pending} notice={actions.notice} onUndo={() => { void actions.undo(); }} />
  </section>;
}
