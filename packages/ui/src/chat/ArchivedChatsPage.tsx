import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Archive, ArchiveRestore, Check, MessageSquare, Search, Trash2, X } from "lucide-react";
import type { CanonicalChatListResponse, CanonicalChatRecord } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Dialog } from "../Dialog.js";
import { ChatLifecycleToast } from "./ChatArchiveFeedback.js";
import { Tooltip } from "../Tooltip.js";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { Checkbox } from "../Checkbox.js";
import { resolveCanonicalChatLifecycleGroup } from "./attention-state.js";
import "./desktop-chat.css";
import { ARCHIVE_DELETE_HOLD_MS, ARCHIVE_RESTORE_UNDO_MS, archivedPlaceLabel, archivedRestoredSentence, type ArchivedStudioOptions } from "./archive-studio.js";

export interface ChatArchiveClient {
  list(input: { lifecycle: "archived"; limit: number; cursor?: string }): Promise<CanonicalChatListResponse>;
  search(query: string, input: { lifecycle: "archived"; limit: number; cursor?: string }): Promise<CanonicalChatListResponse>;
  updateLifecycle(id: string, input: { baseRevision: number; lifecycle: "active" | "archived" }): Promise<CanonicalChatRecord>;
  delete(id: string, requestId: string, archivedRevision?: number): Promise<unknown>;
}
type Row = CanonicalChatListResponse["items"][number];
type Selection = { version: number; rows: Row[]; retryRows: Row[] };
const selectionAt = (selection: Selection, version: number) => selection.version === version ? selection.rows : selection.version + 1 === version ? selection.retryRows : [];
type Project = { id?: string; slug: string; name: string };
const MAX_ROWS = 500;
const requestId = () => `req_${crypto.randomUUID().replaceAll("-", "")}`;
const archiveDate = (row: Row) => new Date(row.chat.archivedAt ?? row.chat.updatedAt);
const recent = (row: Row) => Date.now() - archiveDate(row).getTime() < 7 * 86400_000;
const indexEntries = <T,>(entries: readonly (readonly [string, T])[]) => Object.assign(Object.create(null) as Record<string, T>, Object.fromEntries(entries));
const indexedIds = (ids: readonly string[]) => indexEntries(ids.map(id => [id, true] as const));
const indexProjects = (projects: readonly Project[]) => indexEntries(projects.flatMap(project => [[project.slug, project] as const, ...(project.id ? [[project.id, project] as const] : [])]));
function dateLabel(date: Date) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (date.getTime() >= today) return "Today";
  if (date.getTime() >= today - 86400_000) return "Yesterday";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

interface ArchiveRowsState { rows: Row[]; cursor?: string; status: "loading" | "ready" | "error"; error: string | null }
interface PendingArchivePage { generation: number; removed: Record<string, true>; removedCount: number }
const emptyRows: ArchiveRowsState = { rows: [], status: "loading", error: null };
function useArchivedChatRows(client: ChatArchiveClient, query: string, refreshVersion: number) {
  const [state, setState] = useState<ArchiveRowsState>(emptyRows);
  const [refresh, reload] = useReducer(value => value + 1, 0);
  const generation = useRef(0);
  const pendingPage = useRef<PendingArchivePage | null>(null);
  useEffect(() => {
    const current = ++generation.current;
    setState(emptyRows);
    const timer = window.setTimeout(() => {
      const input = { lifecycle: "archived" as const, limit: 50 };
      void (query ? client.search(query, input) : client.list(input)).then(page => {
        if (generation.current === current) setState({ rows: page.items.slice(0, MAX_ROWS), cursor: page.nextCursor, status: "ready", error: null });
      }).catch((cause: unknown) => {
        console.warn("[chat-archive] Load failed:", cause instanceof Error ? cause.name : "UnknownError");
        if (generation.current === current) setState({ rows: [], status: "error", error: "Archived chats could not be loaded. Try again." });
      });
    }, query ? 180 : 0);
    return () => { generation.current++; pendingPage.current = null; window.clearTimeout(timer); };
  }, [client, query, refresh, refreshVersion]);
  const removeRows = (ids: readonly string[]) => {
    const removed = indexedIds(ids);
    // A pending page may overlap the loaded rows. Keep committed removals out
    // of that response, even after they no longer participate in deduplication.
    // At most MAX_ROWS loaded IDs can be removed during one page request; the
    // request-scoped ledger is discarded on settle, query/authority change or unmount.
    const pending = pendingPage.current;
    if (pending?.generation === generation.current) {
      for (const id of ids) {
        if (!pending.removed[id] && pending.removedCount < MAX_ROWS) { pending.removed[id] = true; pending.removedCount++; }
      }
    }
    setState(previous => ({ ...previous, rows: previous.rows.filter(row => !removed[row.chat.id]) }));
  };
  const loadMore = async () => {
    if (!state.cursor || state.status === "loading" || pendingPage.current || state.rows.length >= MAX_ROWS) return;
    const current = generation.current;
    const pending: PendingArchivePage = { generation: current, removed: indexEntries([]), removedCount: 0 };
    pendingPage.current = pending;
    setState(previous => ({ ...previous, status: "loading", error: null }));
    try {
      const input = { lifecycle: "archived" as const, limit: 50, cursor: state.cursor };
      const page = await (query ? client.search(query, input) : client.list(input));
      if (generation.current !== current) return;
      setState(previous => {
        const known = indexedIds(previous.rows.map(row => row.chat.id));
        return { rows: [...previous.rows, ...page.items.filter(row => !known[row.chat.id] && !pending.removed[row.chat.id])].slice(0, MAX_ROWS), cursor: page.nextCursor, status: "ready", error: null };
      });
    } catch (cause: unknown) {
      console.warn("[chat-archive] Page failed:", cause instanceof Error ? cause.name : "UnknownError");
      if (generation.current === current) setState(previous => ({ ...previous, status: "error", error: "More archived chats could not be loaded. Try again." }));
    } finally {
      if (pendingPage.current === pending) pendingPage.current = null;
    }
  };
  return { ...state, removeRows, reload, loadMore };
}

// Lifecycle mutations deliberately run in order: stop on the first failure so a
// retry targets only failed/unattempted rows, with each revision checked by Gateway.
function sequentially<T>(items: readonly T[], apply: (item: T) => Promise<void>) {
  return items.reduce((prior, item) => prior.then(() => apply(item)), Promise.resolve());
}
function useArchivedChatActions(client: ChatArchiveClient, removeRows: (ids: readonly string[]) => void, reload: () => void, refreshVersion: number, onChanged?: () => void, studio = false) {
  // Retain bounded row snapshots so a refreshed first page cannot strand failed selections.
  const [selection, setSelection] = useState<Selection>({ version: refreshVersion, rows: [], retryRows: [] });
  const [confirmation, setConfirmation] = useState<{ version: number; rows: Row[] } | null>(null);
  // A refreshed list immediately invalidates ordinary selections and confirmations.
  // Only failed targets may survive the next refresh caused by their own action.
  const selected = selectionAt(selection, refreshVersion);
  const deleting = confirmation?.version === refreshVersion ? confirmation.rows : null;
  const setSelected = (update: Row[] | ((rows: Row[]) => Row[]), retryIds?: Record<string, true>) => setSelection(previous => {
    const rows = typeof update === "function" ? update(selectionAt(previous, refreshVersion)) : update;
    return { version: refreshVersion, rows, retryRows: retryIds ? rows.filter(row => retryIds[row.chat.id]) : [] };
  });
  const setDeleting = (update: Row[] | null | ((rows: Row[] | null) => Row[] | null)) => setConfirmation(previous => {
    const current = previous?.version === refreshVersion ? previous.rows : null;
    const rows = typeof update === "function" ? update(current) : update;
    return rows ? { version: refreshVersion, rows } : null;
  });
  const [undo, setUndo] = useState<CanonicalChatRecord[] | null>(null);
  const [operation, setOperation] = useState<"idle" | "applying">("idle");
  const [error, setError] = useState<string | null>(null);
  const authority = useRef(0);
  const locked = useRef(false);
  useEffect(() => {
    authority.current++; locked.current = false;
    setSelection(previous => ({ ...previous, rows: [], retryRows: [] }));
    setConfirmation(null); setUndo(null); setOperation("idle"); setError(null);
    return () => { authority.current++; };
  }, [client]);
  useEffect(() => {
    if (!undo?.length) return;
    // L11.2: restore Undo stays 10 s in Studio v2.
    const timer = window.setTimeout(() => setUndo(null), studio ? ARCHIVE_RESTORE_UNDO_MS : 6000);
    return () => window.clearTimeout(timer);
  }, [studio, undo]);
  // L11.3 + coyote time: a confirmed delete forever is held for 5 s before anything is sent. Undo, or leaving the
  // page, cancels it and nothing is lost.
  const [heldDelete, setHeldDelete] = useState<Row[] | null>(null);
  const heldRows = useRef<Row[] | null>(null);
  const holdTimer = useRef<number | null>(null);
  useEffect(() => () => { if (holdTimer.current !== null) window.clearTimeout(holdTimer.current); }, []);
  const apply = async (targets: Row[], action: "restore" | "delete") => {
    if (locked.current || !targets.length) return;
    const current = authority.current;
    locked.current = true; setOperation("applying"); setError(null);
    const completed: string[] = [];
    const restored: CanonicalChatRecord[] = [];
    try {
      await sequentially(targets, async row => {
        if (authority.current !== current) return;
        if (action === "restore") restored.push(await client.updateLifecycle(row.chat.id, { baseRevision: row.chat.revision, lifecycle: "active" }));
        else await client.delete(row.chat.id, requestId(), row.chat.revision);
        completed.push(row.chat.id);
      });
    } catch (cause: unknown) {
      console.warn("[chat-archive] Action failed:", cause instanceof Error ? cause.name : "UnknownError");
      if (authority.current === current) setError("Some chats could not be updated. Try again.");
    } finally {
      if (authority.current === current) {
        const done = indexedIds(completed);
        removeRows(completed);
        const remaining = indexedIds(targets.filter(row => !done[row.chat.id]).map(row => row.chat.id));
        setSelected(previous => previous.filter(row => !done[row.chat.id]), completed.length && onChanged ? remaining : undefined);
        setDeleting(previous => {
          const remaining = previous?.filter(row => !done[row.chat.id]);
          return remaining?.length ? remaining : null;
        });
        if (restored.length) setUndo(restored);
        if (completed.length) {
          onChanged?.();
        }
        locked.current = false; setOperation("idle");
      }
    }
  };
  const undoRestore = async () => {
    if (!undo?.length || locked.current) return;
    const current = authority.current;
    locked.current = true; setOperation("applying"); setError(null);
    const completed: string[] = [];
    try {
      await sequentially(undo, async row => {
        if (authority.current !== current) return;
        await client.updateLifecycle(row.chat.id, { baseRevision: row.chat.revision, lifecycle: "archived" });
        completed.push(row.chat.id);
      });
    } catch (cause: unknown) {
      console.warn("[chat-archive] Undo failed:", cause instanceof Error ? cause.name : "UnknownError");
      if (authority.current === current) setError("Some chats could not be archived again. Try again.");
    } finally {
      if (authority.current === current) {
        const done = indexedIds(completed);
        setUndo(previous => {
          const remaining = previous?.filter(row => !done[row.chat.id]);
          return remaining?.length ? remaining : null;
        });
        if (completed.length) { reload(); onChanged?.(); }
        locked.current = false; setOperation("idle");
      }
    }
  };
  const toggle = (row: Row) => setSelected(previous => previous.some(item => item.chat.id === row.chat.id)
    ? previous.filter(item => item.chat.id !== row.chat.id) : previous.length < MAX_ROWS ? [...previous, row] : previous);
  const clearForSearch = () => { setSelected([]); setDeleting(null); setError(null); };
  const holdDelete = (added: Row[]) => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    setDeleting(null);
    // A second confirmation during the hold joins the pending one instead of cancelling it.
    const pending = heldRows.current ?? [];
    const rows = [...pending, ...added.filter((row) => !pending.some((held) => held.chat.id === row.chat.id))];
    heldRows.current = rows;
    setHeldDelete(rows);
    // A confirmed deletion waits for a running archive action instead of being dropped by its lock.
    const fire = () => {
      if (locked.current) { holdTimer.current = window.setTimeout(fire, 250); return; }
      holdTimer.current = null;
      heldRows.current = null;
      setHeldDelete(null);
      void apply(rows, "delete");
    };
    holdTimer.current = window.setTimeout(fire, ARCHIVE_DELETE_HOLD_MS);
  };
  const cancelHeldDelete = () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
    heldRows.current = null;
    setHeldDelete(null);
  };
  return { selected, setSelected, deleting, setDeleting, undo, dismissUndo: () => setUndo(null), busy: operation === "applying", error, apply, undoRestore, toggle, clearForSearch,
    heldDelete, holdDelete, cancelHeldDelete };
}

function ArchivedChatRow({ row, projectName, selected, selecting, busy, onToggle, onRestore, onDelete, place }: {
  row: Row; projectName?: string; selected: boolean; selecting: boolean; busy: boolean; place?: string;
  onToggle(): void; onRestore(): void; onDelete(): void;
}) {
  // Studio (Figma L11.1): two-line row, "Chat · <place>" under the title, Restore and Delete forever always visible.
  if (place !== undefined) return <div className="chat-archive-row" data-selected={selected || undefined} data-selecting={selecting || undefined}>
    <span className="chat-archive-check"><MessageSquare size={16} aria-hidden/><Checkbox tone="studio" aria-label={`Select ${row.chat.title}`} checked={selected} disabled={busy} onCheckedChange={onToggle}/></span>
    <span className="chat-archive-title"><span className="chat-archive-name">{row.chat.title}</span><span className="chat-archive-place">{place}</span></span>
    <time dateTime={archiveDate(row).toISOString()}>{dateLabel(archiveDate(row))}</time>
    <div className="chat-archive-row-actions">
      <Button tone="studio" variant="outline" size="sm" aria-label={`Restore ${row.chat.title}`} disabled={busy} onClick={onRestore}>Restore</Button>
      <Button tone="studio" variant="ghost" size="sm" aria-label={`Delete ${row.chat.title}`} disabled={busy} onClick={onDelete}>Delete forever</Button>
    </div>
  </div>;
  return <div className="chat-archive-row" data-selected={selected || undefined} data-selecting={selecting || undefined}>
    <label className="chat-archive-check"><MessageSquare size={16} aria-hidden/><input type="checkbox" aria-label={`Select ${row.chat.title}`} checked={selected} disabled={busy} onChange={onToggle}/><Check className="chat-archive-tick" size={12} aria-hidden/></label>
    <span className="chat-archive-title">{row.chat.title}{place ? <span> · {place}</span> : projectName ? <span> · {projectName}</span> : null}</span>
    <time dateTime={archiveDate(row).toISOString()}>{dateLabel(archiveDate(row))}</time>
    <div className="chat-archive-row-actions"><Tooltip content="Restore"><Button variant="ghost" size="icon" className="desktop-chat-icon" aria-label={`Restore ${row.chat.title}`} disabled={busy} onClick={onRestore}><ArchiveRestore size={14} aria-hidden/></Button></Tooltip>
      <Tooltip content="Delete"><Button variant="ghost" size="icon" className="desktop-chat-icon chat-archive-delete" aria-label={`Delete ${row.chat.title}`} disabled={busy} onClick={onDelete}><Trash2 size={14} aria-hidden/></Button></Tooltip></div>
  </div>;
}
function ArchiveSelection({ count, busy, onRestore, onDelete, onClear }: { count: number; busy: boolean; onRestore(): void; onDelete(): void; onClear(): void }) {
  return <div role="toolbar" aria-label="Archive selection" className="chat-archive-selection"><span>{count} selected</span><div>
    <Button variant="secondary" size="sm" disabled={busy} onClick={onRestore}><ArchiveRestore size={16} aria-hidden/>Restore</Button>
    <Button variant="ghost" size="sm" className="chat-archive-delete" disabled={busy} onClick={onDelete}><Trash2 size={16} aria-hidden/>Delete</Button>
    <Button variant="ghost" size="sm" disabled={busy} onClick={onClear}><X size={16} aria-hidden/>Clear</Button>
  </div></div>;
}

function ArchiveGroups({ groups, projectByRef, selectedIds, selecting, busy, onToggle, onRestore, onDelete, studio }: {
  studio?: ArchivedStudioOptions;
  groups: readonly { label: string; rows: Row[] }[]; projectByRef: Record<string, Project>; selectedIds: Record<string, true>;
  selecting: boolean; busy: boolean; onToggle(row: Row): void; onRestore(row: Row): void; onDelete(row: Row): void;
}) {
  return groups.map(group => group.rows.length ? <div key={group.label || "all"} className="chat-archive-group">{group.label ? <h2>{group.label}</h2> : null}<div>
    {group.rows.map(row => <ArchivedChatRow key={row.chat.id} row={row} projectName={row.projectId ? projectByRef[row.projectId]?.name : undefined}
      {...(studio ? { place: archivedPlaceLabel(row.projectId ? projectByRef[row.projectId]?.name : undefined, studio.computerLabel) } : {})} selected={Boolean(selectedIds[row.chat.id])} selecting={selecting} busy={busy}
      onToggle={() => onToggle(row)} onRestore={() => onRestore(row)} onDelete={() => onDelete(row)}/>)}
  </div></div> : null);
}
function ArchiveDeleteConfirmation({ rows, busy, error, onClose, onConfirm }: { rows: Row[] | null; busy: boolean; error: string | null; onClose(): void; onConfirm(): void }) {
  return <Dialog open={Boolean(rows)} onClose={() => { if (!busy) onClose(); }} aria-label="Delete archived chats?" style={{ maxWidth: 420, borderRadius: 12 }} className="desktop-chat-design chat-archive-confirm">
    <h2>Delete {rows?.length === 1 ? "this chat" : `${rows?.length ?? 0} chats`} forever?</h2><p>{rows?.length === 1 ? "This permanently deletes the chat and its messages. This can’t be undone." : "This permanently deletes the selected chats and their messages. This can’t be undone."}</p>
    <ul aria-label="Chats to delete" style={{ maxHeight: 160, overflowY: "auto", overflowWrap: "anywhere" }}>{rows?.map(row => <li key={row.chat.id}>{row.chat.title}</li>)}</ul>
    {error ? <p role="alert">{error}</p> : null}
    <div><Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="destructive" size="sm" disabled={busy} onClick={onConfirm}>Delete forever</Button></div>
  </Dialog>;
}

function ArchivePageStatus({ status, hasRows, error, query, cursor, capped, busy, onMore, onSearch, onRetry }: {
  status: ArchiveRowsState["status"]; hasRows: boolean; error: string | null; query: string; cursor?: string; capped: boolean; busy: boolean;
  onMore(): void; onSearch(): void; onRetry(): void;
}) {
  return <>
    {status === "loading" ? <p role="status">Loading archived chats…</p> : !hasRows && !error ? <p>{query ? "No archived chats match your search." : "No archived chats."}</p> : null}
    {status === "error" ? <Button variant="ghost" size="sm" aria-label="Retry loading archived chats" onClick={onRetry}>Retry</Button> : null}
    {cursor ? !capped ? <Button variant="ghost" size="sm" disabled={status === "loading" || busy} onClick={onMore}>Show more</Button> : <Button variant="ghost" size="sm" onClick={onSearch}>Search to find more archived chats</Button> : null}
  </>;
}
function ArchiveUndoNotice({ rows, projectByRef, busy, onUndo }: { rows: readonly CanonicalChatRecord[] | null; projectByRef: Record<string, Project>; busy: boolean; onUndo(): void }) {
  const count = rows?.length ?? 0;
  if (!count) return null;
  const destination = archiveRestoreLocation(rows![0]!, rows![0]?.projectId ? projectByRef[rows![0]!.projectId!]?.name : undefined);
  const sameDestination = rows!.every(row => archiveRestoreLocation(row, row.projectId ? projectByRef[row.projectId]?.name : undefined) === destination);
  const label = count === 1 ? `Chat restored to ${destination}` : `${count} chats restored${sameDestination ? ` to ${destination}` : ""}`;
  return <ChatLifecycleToast><span className="chat-lifecycle-label">{label}</span><Button variant="ghost" size="sm" disabled={busy} onClick={onUndo}>Undo</Button></ChatLifecycleToast>;
}

function StudioUndoNotice({ rows, projectByRef, studio, busy, onUndo, onDismiss }: {
  rows: readonly CanonicalChatRecord[] | null; projectByRef: Record<string, Project>; studio: ArchivedStudioOptions; busy: boolean; onUndo(): void; onDismiss(): void;
}) {
  if (!rows?.length) return null;
  const first = rows[0]!;
  const label = rows.length === 1
    ? archivedRestoredSentence(first.chat.title, first.projectId ? projectByRef[first.projectId]?.name : undefined, studio.computerLabel)
    : `Restored ${rows.length} chats · Back where they were.`;
  return <ChatLifecycleToast><span className="chat-lifecycle-label">{label}</span>
    <Button variant="ghost" size="sm" disabled={busy} onClick={onUndo}>Undo</Button>
    {rows.length === 1 && studio.onOpenChat ? <Button variant="ghost" size="sm" onClick={() => { studio.onOpenChat?.(first.chat.id); onDismiss(); }}>Open</Button> : null}
    <Button variant="ghost" size="sm" onClick={onDismiss}>Dismiss</Button>
  </ChatLifecycleToast>;
}

function HeldDeleteNotice({ rows, onUndo }: { rows: readonly Row[] | null; onUndo(): void }) {
  if (!rows?.length) return null;
  const label = rows.length === 1 ? `Deleting “${rows[0]!.chat.title}” forever in 5 s` : `Deleting ${rows.length} chats forever in 5 s`;
  return <ChatLifecycleToast><span className="chat-lifecycle-label">{label}</span><Button variant="ghost" size="sm" onClick={onUndo}>Undo</Button></ChatLifecycleToast>;
}

/** One archive view for both desktop renderers. The caller keys it by verified runtime authority. */
export function ArchivedChatsPage({ client, projects, onChanged, refreshVersion = 0, studio, kindFilter }: {
  client: ChatArchiveClient; projects: readonly Project[]; onChanged?(): void; refreshVersion?: number;
  /** Studio v2 behaviour (studio_v2 && studio_v2_chat); absent keeps the shipped page. */
  studio?: ArchivedStudioOptions;
  /** Studio: the kind tab a host's `__archived__` tab asks for; the owner can still switch. */
  kindFilter?: "all" | "chats";
}) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const page = useArchivedChatRows(client, query.trim(), refreshVersion);
  const actions = useArchivedChatActions(client, page.removeRows, page.reload, refreshVersion, onChanged, Boolean(studio));
  const projectByRef = useMemo(() => indexProjects(projects), [projects]);
  const selectedIds = indexedIds(actions.selected.map(row => row.chat.id));
  const rowById = indexEntries(page.rows.map(row => [row.chat.id, row] as const));
  const selectedRows = actions.selected.map(row => rowById[row.chat.id] ?? row);
  const heldIds = indexedIds((actions.heldDelete ?? []).map(row => row.chat.id));
  const visibleRows = page.rows.filter(row => !heldIds[row.chat.id]);
  // Studio (Figma L11.1) is one list, newest first; the shipped page groups by week.
  const groups = studio ? [{ label: "", rows: visibleRows }] : [{ label: "This week", rows: visibleRows.filter(recent) }, { label: "Earlier", rows: visibleRows.filter(row => !recent(row)) }];
  const [kind, setKind] = useState<string>(kindFilter ?? "all");
  const [requestedKind, setRequestedKind] = useState(kindFilter);
  if (kindFilter !== requestedKind) {
    setRequestedKind(kindFilter);
    if (kindFilter) setKind(kindFilter);
  }
  const error = actions.error ?? page.error;
  return <section aria-label="Archived chats" className="desktop-chat-design chat-archive-page" data-studio={studio ? "" : undefined} onKeyDown={event => {
    if (event.key === "Escape" && !actions.deleting && !actions.busy) { event.stopPropagation(); actions.setSelected([]); }
  }}>
    <div className="chat-archive-content">
      <header className="chat-archive-header"><div>{studio
          ? <><Archive className="chat-archive-icon" size={16} aria-hidden/><h1>Archived</h1><p>Stopped and hidden from the sidebar. Files stay on each computer.</p></>
          : <><h1>Archived chats</h1><p>Restore a chat to put it back where it was.</p></>}</div>
        <label className="chat-archive-search"><Search size={16} aria-hidden/><Input ref={searchRef} aria-label={studio ? "Search archived" : "Search archived chats"} type="search" maxLength={200} placeholder={studio ? "Search archived" : "Search"} value={query} disabled={actions.busy} onChange={event => { actions.clearForSearch(); setQuery(event.target.value); }}/></label>
      </header>
      {studio && visibleRows.length ? <div className="chat-archive-kinds">
        {/* Only chats have a provider today; sessions (WS-4) and projects (WS-3) appear when they register. */}
        <PageTabs label="Archived kinds" value={kind} onChange={setKind}
          items={[{ id: "all", label: `All ${visibleRows.length}${page.cursor ? "+" : ""}` }, { id: "chats", label: `Chats ${visibleRows.length}${page.cursor ? "+" : ""}` }]}/>
      </div> : null}
      {actions.selected.length ? <ArchiveSelection count={actions.selected.length} busy={actions.busy} onRestore={() => { void actions.apply(selectedRows, "restore"); }} onDelete={() => actions.setDeleting(selectedRows)} onClear={() => actions.setSelected([])}/> : null}
      {error && !actions.deleting ? <div role="alert"><p>{error}</p>{actions.error ? <Button variant="ghost" size="sm" disabled={actions.busy} onClick={page.reload}>Reload archives</Button> : null}</div> : null}
      <ArchiveGroups {...(studio ? { studio } : {})} groups={groups} projectByRef={projectByRef} selectedIds={selectedIds} selecting={actions.selected.length > 0} busy={actions.busy}
        onToggle={actions.toggle} onRestore={row => { void actions.apply([row], "restore"); }} onDelete={row => actions.setDeleting([row])}/>
      <ArchivePageStatus status={page.status} hasRows={visibleRows.length > 0} error={error} query={query.trim()} cursor={page.cursor} capped={page.rows.length >= MAX_ROWS} busy={actions.busy}
        onMore={() => { void page.loadMore(); }} onSearch={() => searchRef.current?.focus()} onRetry={() => { if (page.cursor && page.rows.length) void page.loadMore(); else page.reload(); }}/>
    </div>
    {studio
      ? <StudioUndoNotice rows={actions.undo} projectByRef={projectByRef} studio={studio} busy={actions.busy} onUndo={() => { void actions.undoRestore(); }} onDismiss={actions.dismissUndo}/>
      : <ArchiveUndoNotice rows={actions.undo} projectByRef={projectByRef} busy={actions.busy} onUndo={() => { void actions.undoRestore(); }}/>}
    {studio ? <HeldDeleteNotice rows={actions.heldDelete} onUndo={actions.cancelHeldDelete}/> : null}
    <ArchiveDeleteConfirmation rows={actions.deleting} busy={actions.busy} error={actions.error} onClose={() => actions.setDeleting(null)}
      onConfirm={() => { if (!actions.deleting) return; if (studio) actions.holdDelete(actions.deleting); else void actions.apply(actions.deleting, "delete"); }}/>
  </section>;
}


export function archiveRestoreLocation(record: Parameters<typeof resolveCanonicalChatLifecycleGroup>[0], projectName?: string) {
  const groupNames = { needsYou: "Needs you", working: "Working", done: "Done", recent: "Done" };
  const group = groupNames[resolveCanonicalChatLifecycleGroup(record)];
  return projectName ? `${group} · ${projectName}` : group;
}
