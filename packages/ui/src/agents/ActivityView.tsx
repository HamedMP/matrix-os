import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "../Button.js";
import { inboxPill, isNeedsYou, type InboxActionType } from "@matrix-os/contracts/agents-orchestration";
import { inboxRowKey, inboxRows, summarizeInbox, type InboxRowModel } from "./inbox-model.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { InboxCoverage } from "./InboxCoverage.js";
import { InboxEmpty } from "./InboxEmpty.js";
import { InboxRow } from "./InboxRow.js";
import { DOT, PILL_LABEL, PILL_STYLE, rowSubtitle } from "./inbox-presentation.js";
import { UndoBar } from "./ActivityInbox.js";
import { approvalFor, useInboxActions, type InboxOpenHandler } from "./inbox-actions.js";
import { useAgentsInbox, useNow } from "./use-agents-inbox.js";
import { muted, border } from "./agent-styles.js";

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
 * 3c.3 Activity: needs-you first, then finished work and rabbit tasks; the selected
 * item previews on the right with the waiting prompt tinted. ⌘⇧A selects the next needs-you item.
 */
export function ActivityView({ store, onOpen, device, onOpenComputers }: { store: AgentsInboxStore; onOpen: InboxOpenHandler; device: string; onOpenComputers?: () => void }) {
  const computers = useAgentsInbox(store);
  const now = useNow();
  const rows = useMemo(() => inboxRows(computers), [computers]);
  const grouped = useMemo(() => groups(rows), [rows]);
  const ordered = useMemo(() => grouped.flatMap((group) => group.rows), [grouped]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected = ordered.find((row) => inboxRowKey(row) === selectedKey) ?? ordered[0] ?? null;
  const summary = summarizeInbox(computers);
  const actions = useInboxActions(store, onOpen);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== "a") return;
      const needs = ordered.filter((row) => isNeedsYou(row.item.kind));
      if (needs.length === 0) return;
      event.preventDefault();
      const index = selected ? needs.indexOf(selected) : -1;
      setSelectedKey(inboxRowKey(needs[(index + 1) % needs.length]!));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, selected]);

  return <div className={selected
    ? "relative grid min-h-0 flex-1 grid-cols-[minmax(240px,320px)_minmax(0,1fr)]"
    : "relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto"}
    style={summary.kind === "caught_up" ? { paddingBottom: "min(120px, 15vh)" } : undefined}>
    {selected ? <>
      <div className="min-h-0 overflow-y-auto border-r p-2" style={border}>
        {summary.kind === "items" && summary.unreachable.length > 0 && <InboxCoverage computers={computers} onRetry={store.retry} />}
        {grouped.map((group) => <div key={group.id} className="mb-2">
          <p className="px-3 pb-1 pt-2 text-[11px] font-medium" style={muted}>{group.label}</p>
          {group.rows.map((row) => <InboxRow key={inboxRowKey(row)} row={row} now={now} selected={row === selected} onSelect={() => setSelectedKey(inboxRowKey(row))} />)}
        </div>)}
      </div>
      <div className="min-h-0 overflow-y-auto p-4">
        <ItemPreview key={inboxRowKey(selected)} row={selected} approval={approvalFor(store, selected, device, true)} onAction={type => actions.run(selected, type)} />
      </div>
    </> : <InboxEmpty summary={summary} computers={computers} onRetry={store.retry} onOpenComputers={onOpenComputers} />}
    <UndoBar pending={actions.pending} notice={actions.notice} onUndo={() => { void actions.undo(); }} />
  </div>;
}

function ItemPreview({ row, onAction, approval }: { row: InboxRowModel; onAction(type: InboxActionType): Promise<void>; approval?: ReactNode }) {
  const pill = inboxPill(row.item.kind);
  const waiting = pill === "needs_you" || pill === "stalled";
  const [pendingAction, setPendingAction] = useState(false);
  const stalled = row.item.source === "watchdog" && row.item.kind === "stalled";
  async function run(type: InboxActionType) {
    setPendingAction(true);
    try { await onAction(type); } finally { setPendingAction(false); }
  }
  return <article aria-label={row.item.title} className="flex flex-col gap-3 rounded-xl border p-4" style={waiting ? { borderColor: DOT[pill] } : border}>
    <div className="flex items-center gap-2">
      {stalled && <img src={new URL("./stalled-rabbit.webp", import.meta.url).href} alt="" width={64} height={64} />}
      <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{rowSubtitle(row.item, row.computerName)}</h2>
      <span className="rounded px-1.5 py-0.5 text-[11px] font-medium" style={PILL_STYLE[pill]}>{PILL_LABEL[pill]}</span>
    </div>
    {approval ?? null}
    {!approval && row.item.preview ? <p className="whitespace-pre-wrap rounded-lg p-3 font-mono text-xs"
      style={{ background: waiting ? PILL_STYLE[pill].background : "var(--studio-surface-sunken, var(--muted))" }}>{row.item.preview}</p> : null}
    <div className="flex flex-wrap gap-1.5">
      {stalled && row.item.actions.filter(action => action.type === "nudge" || action.type === "interrupt").map(action =>
        <Button key={action.type} tone="studio" size="sm" variant={action.type === "nudge" ? "primary" : "outline"}
          disabled={pendingAction} onClick={() => void run(action.type)}>{action.label}</Button>)}
      {row.item.target.kind !== "none" && <Button tone="studio" size="sm" variant={stalled ? "outline" : "primary"}
        onClick={() => void onAction("open")}>{stalled ? "Open pane" : "Open in Studio"}</Button>}
      {row.item.actions.some((action) => action.type === "snooze") ? <button type="button" className="rounded-md border px-2.5 py-1 text-xs" style={border} onClick={() => onAction("snooze")}>Snooze 1 day</button> : null}
      {row.item.actions.some((action) => action.type === "dismiss") ? <button type="button" className="rounded-md border px-2.5 py-1 text-xs" style={border} onClick={() => onAction("dismiss")}>Dismiss</button> : null}
    </div>
  </article>;
}
