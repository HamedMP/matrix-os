import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { inboxPill, isNeedsYou } from "@matrix-os/contracts/agents-orchestration";
import { inboxRows, summarizeInbox, type InboxRowModel } from "./inbox-model.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { InboxEmpty } from "./InboxEmpty.js";
import { InboxRow } from "./InboxRow.js";
import { PILL_LABEL, PILL_STYLE, rowSubtitle } from "./inbox-presentation.js";
import { UndoBar } from "./ActivityInbox.js";
import { approvalFor, useInboxActions, type InboxOpenHandler } from "./inbox-actions.js";
import { useAgentsInbox, useNow } from "./use-agents-inbox.js";
import { SpawnPicker } from "./SpawnPicker.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };

function groups(rows: readonly InboxRowModel[]) {
  const needs = rows.filter((row) => row.item.source !== "rabbit" && isNeedsYou(row.item.kind));
  const finished = rows.filter((row) => row.item.source !== "rabbit" && !isNeedsYou(row.item.kind));
  const rabbits = rows.filter((row) => row.item.source === "rabbit");
  return [
    { id: "needs", label: `Needs you · ${needs.length}`, rows: needs },
    { id: "finished", label: "Finished", rows: finished },
    { id: "rabbits", label: "Rabbits", rows: rabbits },
  ].filter((group) => group.rows.length > 0);
}

/**
 * 3c.3 Agents page, Activity tab: needs-you first, then finished work and rabbit
 * tasks; the selected item previews on the right with the waiting prompt tinted.
 * ⌘⇧A selects the next needs-you item.
 */
export function AgentsPage({ store, onOpen, device, computerCount = 1 }: {
  store: AgentsInboxStore;
  onOpen: InboxOpenHandler;
  device: string;
  computerCount?: number;
}) {
  const computers = useAgentsInbox(store);
  const now = useNow();
  const rows = useMemo(() => inboxRows(computers), [computers]);
  const grouped = useMemo(() => groups(rows), [rows]);
  const ordered = useMemo(() => grouped.flatMap((group) => group.rows), [grouped]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = ordered.find((row) => row.item.id === selectedId) ?? ordered[0] ?? null;
  const summary = summarizeInbox(computers);
  const actions = useInboxActions(store, onOpen);
  const needsCount = rows.filter((row) => isNeedsYou(row.item.kind)).length;
  const [spawning, setSpawning] = useState(false);
  const spawnClient = computers[0] ? store.clientFor(computers[0].computerId) : null;

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== "a") return;
      const needs = ordered.filter((row) => isNeedsYou(row.item.kind));
      if (needs.length === 0) return;
      event.preventDefault();
      const index = needs.findIndex((row) => row.item.id === selected?.item.id);
      setSelectedId(needs[(index + 1) % needs.length]!.item.id);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, selected]);

  return <section aria-label="Agents" className="relative flex h-full min-h-0 flex-col" data-testid="agents-page">
    <header className="flex items-baseline gap-3 px-5 pt-4">
      <h1 className="text-lg font-semibold">Agents</h1>
      <p className="text-xs" style={muted}>{computerCount > 1 ? `across ${computerCount} computers` : "on this computer"}</p>
      <button type="button" className="ml-auto text-xs font-medium" disabled={rows.every((row) => row.item.readAt)}
        onClick={() => { void store.markAllRead(device); }}>Mark all read</button>
      {spawnClient ? <button type="button" className="rounded-md px-2.5 py-1 text-xs font-medium" data-testid="new-agent"
        style={{ background: "var(--text-primary, var(--foreground))", color: "var(--bg-surface, var(--background))" }}
        onClick={() => setSpawning(true)}>New agent</button> : null}
    </header>
    {spawnClient ? <SpawnPicker open={spawning} onClose={() => setSpawning(false)} client={spawnClient} initialTarget="tab"
      onSpawned={(node) => {
        // A person spawning in the foreground goes there; background spawns stay out of the way (SPN-5).
        if (node.focus) onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId: computers[0]!.computerId });
      }} /> : null}
    <nav role="tablist" aria-label="Agents views" className="flex gap-4 border-b px-5" style={border}>
      <button type="button" role="tab" aria-selected="true" className="border-b-2 py-2 text-xs font-medium" style={{ borderColor: "var(--text-primary, var(--foreground))" }}>
        Activity {needsCount > 0 ? <span style={{ color: "#EA580C" }}>{needsCount}</span> : null}
      </button>
    </nav>
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(240px,320px)_minmax(0,1fr)]">
      <div className="min-h-0 overflow-y-auto border-r p-2" style={border}>
        {grouped.length === 0 ? <InboxEmpty summary={summary} onRetry={() => store.retry()} /> : grouped.map((group) => <div key={group.id} className="mb-2">
          <p className="px-3 pb-1 pt-2 text-[11px] font-medium" style={muted}>{group.label}</p>
          {group.rows.map((row) => <InboxRow key={row.item.id} row={row} now={now} selected={row.item.id === selected?.item.id} onSelect={() => setSelectedId(row.item.id)} />)}
        </div>)}
        {summary.kind === "items" && summary.unreachable.length > 0
          ? <p className="px-3 py-2 text-xs" style={muted}>{summary.unreachable.join(", ")} unreachable</p> : null}
      </div>
      <div className="min-h-0 overflow-y-auto p-4">
        {selected ? <ItemPreview key={selected.item.id} row={selected} approval={approvalFor(store, selected, device, true)} onAction={(type) => { void actions.run(selected, type); }} /> : null}
      </div>
    </div>
    <UndoBar pending={actions.pending} notice={actions.notice} onUndo={() => { void actions.undo(); }} />
  </section>;
}

function ItemPreview({ row, onAction, approval }: { row: InboxRowModel; onAction(type: "open" | "dismiss" | "snooze"): void; approval?: ReactNode }) {
  const pill = inboxPill(row.item.kind);
  const waiting = pill === "needs_you" || pill === "stalled";
  return <article aria-label={row.item.title} className="flex flex-col gap-3 rounded-xl border p-4" style={{ ...border, ...(waiting ? { borderColor: "#EA580C" } : {}) }}>
    <div className="flex items-center gap-2">
      <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{rowSubtitle(row.item, row.computerName)}</h2>
      <span className="rounded px-1.5 py-0.5 text-[11px] font-medium" style={PILL_STYLE[pill]}>{PILL_LABEL[pill]}</span>
    </div>
    {approval ?? null}
    {!approval && row.item.preview ? <p className="whitespace-pre-wrap rounded-lg p-3 font-mono text-xs"
      style={waiting ? { background: "rgba(234, 88, 12, 0.08)" } : { background: "var(--bg-sunken, var(--muted))" }}>{row.item.preview}</p> : null}
    <div className="flex flex-wrap gap-1.5">
      <button type="button" className="rounded-md px-2.5 py-1 text-xs font-medium" onClick={() => onAction("open")}
        style={{ background: "var(--text-primary, var(--foreground))", color: "var(--bg-surface, var(--background))" }}>Open in Studio</button>
      {row.item.actions.some((action) => action.type === "snooze") ? <button type="button" className="rounded-md border px-2.5 py-1 text-xs" style={border} onClick={() => onAction("snooze")}>Snooze 1 day</button> : null}
      {row.item.actions.some((action) => action.type === "dismiss") ? <button type="button" className="rounded-md border px-2.5 py-1 text-xs" style={border} onClick={() => onAction("dismiss")}>Dismiss</button> : null}
    </div>
  </article>;
}
