import { AgentsInfoTip } from "./AgentsInfoTip.js";
import { StallInspector } from "./StallInspector.js";
import type { AgentsClient } from "./agents-client.js";
import { Fragment, useId, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "../Button.js";
import { inboxPill, isNeedsYou, type InboxActionType, type InboxPill } from "@matrix-os/contracts/agents-orchestration";
import { AlarmClock, Columns2, Maximize2, Rows2, X } from "lucide-react";
import { Status } from "../studio/primitives/Status.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { MachineChip } from "../studio/primitives/MachineChip.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { isAgentMarkKind, type MachineConnection } from "../studio/primitives/primitive-model.js";
import type { StudioStatusKind } from "../studio/icon-map.js";
import "./agents-page.css";
import { countsAsNeedsYou, inboxRowKey, inboxRows, MAYBE_INPUT_KIND, summarizeInbox, type ComputerInboxState, type InboxRowModel } from "./inbox-model.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { InboxCoverage } from "./InboxCoverage.js";
import { InboxEmpty } from "./InboxEmpty.js";
import { ActivityFilters, emptyFilterLabel, type ActivityFilter } from "./ActivityFilters.js";
import { ActivityWatchdogRow, isPreventedWait, PreventedWaitRow } from "./ActivityWatchdogRow.js";
import { InboxRow } from "./InboxRow.js";
import { BlockedRow, isBlockedRow, type BlockedActions } from "./BlockedRow.js";
import { DOT, PILL_LABEL, PILL_STYLE, rowSubtitle } from "./inbox-presentation.js";
import { UndoBar } from "./ActivityInbox.js";
import { approvalFor, useInboxActions, type InboxOpenHandler } from "./inbox-actions.js";
import { useActivityReview, useAgentsInbox, useNow } from "./use-agents-inbox.js";
import { muted, border } from "./agent-styles.js";

function groups(rows: readonly InboxRowModel[]) {
  const guessed = rows.filter((row) => row.item.kind === MAYBE_INPUT_KIND);
  const rest = rows.filter((row) => row.item.kind !== MAYBE_INPUT_KIND);
  const needs = rest.filter((row) => row.item.source !== "rabbit" && isNeedsYou(row.item.kind));
  const finished = rest.filter((row) => row.item.source !== "rabbit" && !isNeedsYou(row.item.kind));
  const rabbits = rest.filter((row) => row.item.source === "rabbit");
  return [
    { id: "needs", label: `Needs you · ${needs.length}`, rows: needs },
    { id: "finished", label: "Finished", rows: finished },
    { id: "rabbits", label: "Rabbits", rows: rabbits },
    // Figma 85.11: guessed waits sit apart, silent and uncounted.
    { id: "maybe", label: "Maybe blocked", rows: guessed },
  ].filter((group) => group.rows.length > 0);
}

/**
 * 3c.3 Activity: needs-you first, then finished work and rabbit tasks; the selected
 * item previews on the right with the waiting prompt tinted. ⌘⇧A selects the next needs-you item.
 */
export function ActivityView({ store, onOpen, device, onOpenComputers, onSpaceTree, blockedActions, computerId, needsYouOnly = false }: { store: AgentsInboxStore; computerId?: string; onOpen: InboxOpenHandler; device: string; onOpenComputers?: () => void; onSpaceTree?: (computerId: string) => void; blockedActions?: BlockedActions; needsYouOnly?: boolean }) {
  const inventory = useAgentsInbox(store);
  const computers = useMemo(() => computerId ? inventory.filter(computer => computer.computerId === computerId) : inventory, [computerId, inventory]);
  const now = useNow();
  const rows = useMemo(() => {
    const all = inboxRows(computers);
    return needsYouOnly ? all.filter(row => countsAsNeedsYou(row.item.kind)) : all;
  }, [computers, needsYouOnly]);
  const summary = summarizeInbox(computers);
  const expanded = rows.some(row => isWatchdogRow(row) || isPreventedWait(row) || isBlockedRow(row)) || summary.kind === "partial";
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const activeFilter = expanded && !needsYouOnly ? filter : "all";
  const visible = useMemo(() => activeFilter === "all" ? rows : rows.filter(row =>
    row.item.kind === activeFilter || (activeFilter === "deadlock" && isPreventedWait(row))), [activeFilter, rows]);
  const grouped = useMemo(() => groups(visible), [visible]);
  const ordered = useMemo(() => grouped.flatMap((group) => group.rows), [grouped]);
  // Undefined selects the first available item; null means the person closed the preview.
  const [selectedKey, setSelectedKey] = useState<string | null>();
  const [split, setSplit] = useState<{ pinnedKey: string; direction: "right" | "down" } | null>(null);
  const review = useActivityReview(store);
  useEffect(() => {
    if (!review || (computerId && review.computerId !== computerId)) return;
    const match = rows.find(row => row.computerId === review.computerId && row.item.id === review.itemId);
    if (match) {
      setFilter("all");
      setSplit(null);
      setSelectedKey(inboxRowKey(match));
    } else {
      const computer = computers.find(entry => entry.computerId === review.computerId);
      if (computer?.status === "loading" || computer?.status === "idle") return;
    }
    store.activityReview?.select(null);
  }, [review, rows, computers, computerId, store]);
  // Blocked cards (85.11) carry their own actions: the inspector shows the other kinds.
  const inspectable = ordered.filter((row) => !isBlockedRow(row));
  const pinned = !expanded && split ? inspectable.find(row => inboxRowKey(row) === split.pinnedKey) : undefined;
  const available = inspectable.filter(row => row !== pinned);
  const selected = selectedKey === null && !expanded ? null : available.find(row => inboxRowKey(row) === selectedKey) ?? available[0] ?? null;
  const inspector = useRef<HTMLDivElement>(null);
  const [cycleActionsTarget, setCycleActionsTarget] = useState<HTMLDivElement | null>(null);
  const [stallStatusTarget, setStallStatusTarget] = useState<HTMLDivElement | null>(null);
  const actions = useInboxActions(store, onOpen);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== "a") return;
      const needs = ordered.filter((row) => isNeedsYou(row.item.kind));
      if (needs.length === 0) return;
      event.preventDefault();
      const index = selected ? needs.indexOf(selected) : -1;
      setSplit(null);
      setSelectedKey(inboxRowKey(needs[(index + 1) % needs.length]!));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, selected]);

  function rowButton(row: InboxRowModel) {
    const key = inboxRowKey(row);
    const select = () => {
      if (pinned === row) setSplit(null);
      setSelectedKey(key);
    };
    if (isPreventedWait(row)) return <PreventedWaitRow key={key} row={row} selected={row === selected} onSelect={select} />;
    if (expanded && isBlockedRow(row)) {
      const callbacks = row.item.actions.some(action => action.type === "not_blocked")
        ? { not_blocked: () => void actions.run(row, "not_blocked"), ...blockedActions } : blockedActions;
      return <BlockedRow key={key} row={row} actions={callbacks} onOpen={() => void actions.run(row, "open")} />;
    }
    if (expanded && isWatchdogRow(row)) {
      const computer = computers.find(entry => entry.computerId === row.computerId);
      const node = row.item.sourceRef.startsWith("stall:") ? computer?.nodes[row.item.sourceRef.slice(6)] : undefined;
      const progressAt = node?.state === "live" && node.agentStatus === "working" ? node.lastProgressAt : undefined;
      return <Fragment key={key}><ActivityWatchdogRow row={row} now={row.lastSeenAt ?? now} progressAt={progressAt}
        selected={row === selected} onSelect={select} cycleActionsRef={setCycleActionsTarget}
        onShowCycle={() => { select(); inspector.current?.focus(); }} onAction={type => actions.run(row, type)} />
        {row === selected && row.item.kind === "stalled" && <div className="contents" ref={setStallStatusTarget} />}
      </Fragment>;
    }
    return <InboxRow key={key} row={row} now={now} selected={row === selected} onSelect={select} />;
  }

  function detail(row: InboxRowModel, fixed: boolean) {
    const pane = !expanded ? {
      canSplit: inspectable.length > 1,
      split: (direction: "right" | "down") => setSplit({ pinnedKey: inboxRowKey(pinned ?? row), direction }),
      close: () => {
        setSplit(null);
        if (!fixed) setSelectedKey(pinned ? inboxRowKey(pinned) : null);
      },
    } : undefined;
    return <ItemPreview key={inboxRowKey(row)} row={row} client={store.clientFor(row.computerId)} stallStatusTarget={stallStatusTarget}
      pane={pane} source={paneSourceOf(computers, row)} approval={fixed ? undefined : approvalFor(store, row, device, true, onSpaceTree, cycleActionsTarget, () => actions.run(row, "dismiss"))}
      onAction={type => actions.run(row, type)} />;
  }

  return <div className="relative flex min-h-0 flex-1 flex-col">
    {expanded && !needsYouOnly && <ActivityFilters active={activeFilter} onChange={setFilter} rows={rows} />}
    {ordered.length > 0 ? <div className={expanded
      ? "grid min-h-0 flex-1 grid-cols-1 gap-5 overflow-x-hidden overflow-y-auto px-7 pb-5 md:grid-cols-[minmax(0,min(39%,520px))_minmax(0,1fr)]"
      : "agents-activity"} data-preview={selected || pinned ? "open" : "closed"}>
      <section aria-label="Activity items" className={expanded ? "flex min-w-0 flex-col gap-3 md:overflow-y-auto" : "agents-activity-list"} style={expanded ? border : undefined}>
        {summary.kind === "items" && summary.unreachable.length > 0 && <InboxCoverage computers={computers} onRetry={store.retry} />}
        {grouped.map(group => <div key={group.id} className={expanded ? "contents" : "agents-activity-group"}>
          {!expanded ? <h2 className="agents-activity-section">{group.label}</h2>
            : group.id === "maybe" ? <p className="agents-blocked-section">Maybe blocked <span>Guessed · silent · no badge</span></p> : null}
          {group.rows.map(rowButton)}
        </div>)}
      </section>
      <div ref={inspector} tabIndex={-1} data-split={pinned && selected ? split?.direction : undefined} className={expanded ? "min-w-0 overflow-x-hidden rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] md:overflow-y-auto" : "agents-activity-preview"}>
        {pinned && detail(pinned, true)}
        {selected && detail(selected, false)}
      </div>
    </div> : <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto"
      style={summary.kind === "caught_up" ? { paddingBottom: "min(120px, 15vh)" } : undefined}>
      {summary.kind === "items" && summary.unreachable.length > 0 && <InboxCoverage computers={computers} onRetry={store.retry} />}
      {summary.kind === "items" ? <p role="status" className="p-5 text-sm" style={muted}>{needsYouOnly && activeFilter === "all" ? "Nothing needs you" : emptyFilterLabel(activeFilter)}</p>
        : <InboxEmpty summary={summary} computers={computers} onRetry={store.retry} onOpenComputers={onOpenComputers} />}
    </div>}
    <UndoBar pending={actions.pending} notice={actions.notice} onUndo={() => { void actions.undo(); }} />
  </div>;
}

function isWatchdogRow(row: InboxRowModel): boolean {
  return row.item.source === "watchdog" && (row.item.kind === "stalled" || row.item.kind === "deadlock");
}

interface PreviewControls {
  canSplit: boolean;
  split(direction: "right" | "down"): void;
  close(): void;
}

function ItemPreview({ row, onAction, approval, client, stallStatusTarget, pane, source }: { row: InboxRowModel; client: AgentsClient | null; stallStatusTarget: HTMLElement | null; pane?: PreviewControls; onAction(type: InboxActionType): Promise<void>; approval?: ReactNode; source?: PaneSource }) {
  const pill = inboxPill(row.item.kind);
  const waiting = pill === "needs_you" || pill === "stalled";
  const [pendingAction, setPendingAction] = useState(false);
  const moveDescription = useId();
  const stalled = row.item.source === "watchdog" && row.item.kind === "stalled";
  async function run(type: InboxActionType) {
    setPendingAction(true);
    try { await onAction(type); } finally { setPendingAction(false); }
  }
  const deadlock = row.item.source === "watchdog" && row.item.kind === "deadlock" && approval;
  if (deadlock) return <article aria-label={row.item.title} className="rounded-xl border p-5" style={border}>
    {approval}
  </article>;
  if (!stalled && (pane || !approval)) return <TerminalPanePreview row={row} pill={pill} waiting={waiting} onAction={onAction} pane={pane} source={source}>{approval}</TerminalPanePreview>;
  return <article aria-label={row.item.title} className="flex flex-col gap-3 rounded-xl border p-4" style={waiting && !stalled ? { borderColor: DOT[pill] } : border}>
    {stalled && client ? <StallInspector key={row.item.id} client={client} itemId={row.item.id} statusTarget={stallStatusTarget}
      title={row.item.title} subtitle={[row.item.harness, row.computerName].filter(Boolean).join(" · ")} /> : <>
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{rowSubtitle(row.item, row.computerName)}</h2>
        <span className="rounded px-1.5 py-0.5 text-[11px] font-medium" style={PILL_STYLE[pill]}>{PILL_LABEL[pill]}</span>
      </div>
      {approval ?? null}
    </>}
    {!approval && !stalled && row.item.preview ? <p className="whitespace-pre-wrap rounded-lg p-3 font-mono text-xs"
      style={{ background: waiting ? PILL_STYLE[pill].background : "var(--studio-surface-sunken, var(--muted))" }}>{row.item.preview}</p> : null}
    <div className="flex flex-wrap gap-1.5">
      {stalled && row.item.actions.filter(action => action.type === "nudge" || action.type === "interrupt").map(action =>
        <Button key={action.type} tone="studio" size="sm" variant={action.type === "nudge" ? "primary" : "outline"}
          disabled={pendingAction} onClick={() => void run(action.type)}>{action.label}</Button>)}
      {row.item.target.kind !== "none" && <Button tone="studio" size="sm" variant={stalled ? "outline" : "primary"}
        onClick={() => void onAction("open")}>{stalled ? "Open pane" : "Open in Studio"}</Button>}
      {row.item.actions.some((action) => action.type === "snooze") ? <button type="button" className="rounded-md border px-2.5 py-1 text-xs" style={border} onClick={() => onAction("snooze")}>Snooze 1 day</button> : null}
      {row.item.actions.some((action) => action.type === "dismiss") ? <button type="button" className="rounded-md border px-2.5 py-1 text-xs" style={border} onClick={() => onAction("dismiss")}>Dismiss</button> : null}
      {stalled && <>
        <Button tone="studio" variant="outline" size="sm" disabled aria-describedby={moveDescription}
          title="Switching this agent’s harness or account is unavailable on this computer.">Move…</Button>
        <span id={moveDescription} className="sr-only">Switching this agent’s harness or account is unavailable on this computer.</span>
        <div className="ml-auto flex items-center gap-1 text-xs" style={muted}>Re-pings once at 30m.
          <AgentsInfoTip text="An unread, delivered stall gets one reminder after 30 minutes." />
        </div>
      </>}
    </div>
  </article>;
}

/**
 * Figma 3c.3 `3039:5826`: the selected item as its terminal pane: header (status, agent mark, name, where,
 * computer, actions) over a mono body; a needs-you prompt is tinted. Open jumps to the live terminal.
 */
function TerminalPanePreview({ row, pill, waiting, onAction, pane, source, children }: { row: InboxRowModel; pill: InboxPill; waiting: boolean; onAction(type: InboxActionType): Promise<void>; pane?: PreviewControls; source?: PaneSource; children?: ReactNode }) {
  const { item } = row;
  const canOpen = item.target.kind !== "none";
  // Figma 3c.3: the header names the agent's terminal ("ux-pass") with a faint where-line; the question goes in the body.
  const name = source?.agentName ?? item.title;
  const where = [source?.agentName ? item.harness : null, item.source === "rabbit" ? "rabbit" : null].filter(Boolean).join(" · ") || (source?.agentName ? null : item.harness);
  const status: StudioStatusKind = pill === "needs_you" || pill === "stalled" ? "needs-you" : pill === "failed" ? "failed" : pill === "done" ? "done" : "idle";
  return <article aria-label={item.title} className="agents-pane" data-tone={waiting ? "needs-you" : undefined}>
    <header className="agents-pane-header">
      <Status status={status} label={PILL_LABEL[pill]} />
      {item.harness && isAgentMarkKind(item.harness) ? <AgentMark agent={item.harness} /> : null}
      <span className="agents-pane-name">{name}</span>
      <span className="agents-pane-where">{where}</span>
      <MachineChip name={row.computerName} kind="matrix" connection={source?.connection ?? "connected"} />
      {pane && <>
        <IconButton icon={Columns2} label="Split right" disabled={!pane.canSplit} onClick={() => pane.split("right")} />
        <IconButton icon={Rows2} label="Split down" disabled={!pane.canSplit} onClick={() => pane.split("down")} />
      </>}
      {canOpen ? <IconButton icon={Maximize2} label="Open in Studio" onClick={() => void onAction("open")} /> : null}
      {pane && <IconButton icon={X} label="Close preview" onClick={pane.close} />}
    </header>
    <div className="agents-pane-body">
      {children ?? (item.preview || source?.agentName ? <div className="agents-pane-prompt" data-tone={waiting ? "needs-you" : undefined}>
        {source?.agentName ? <p>{item.title}</p> : null}
        {item.preview ? <p className={source?.agentName ? "agents-pane-detail" : undefined}>{item.preview}</p> : null}
        {waiting && canOpen ? <p><button type="button" className="agents-pane-answer" onClick={() => void onAction("open")}>› Answer in the terminal</button></p> : null}
      </div> : <p className="agents-pane-empty">{PILL_LABEL[pill]}</p>)}
      {item.actions.some((action) => action.type === "snooze") ? <IconButton icon={AlarmClock} label="Snooze 1 day" onClick={() => void onAction("snooze")} /> : null}
      {item.actions.some((action) => action.type === "dismiss") ? <IconButton icon={X} label="Dismiss" onClick={() => void onAction("dismiss")} /> : null}
    </div>
  </article>;
}

/** What the pane header shows about the item's agent: its terminal name and its computer's connection. */
interface PaneSource { agentName: string | null; connection: MachineConnection }

function paneSourceOf(computers: readonly ComputerInboxState[], row: InboxRowModel): PaneSource {
  const computer = computers.find((entry) => entry.computerId === row.computerId);
  const target = row.item.target;
  const node = computer && (target.kind === "terminal" || target.kind === "approval")
    ? Object.values(computer.nodes).find((entry) => entry.workspaceId === target.workspaceId && entry.tabId === target.tabId) : undefined;
  const connection: MachineConnection = !computer || computer.connection === "live" || computer.connection === "connecting" ? "connected"
    : computer.connection === "reconnecting" ? "reconnecting" : "offline";
  return { agentName: node?.name ?? null, connection };
}
