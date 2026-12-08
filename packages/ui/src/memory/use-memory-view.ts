import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoryItem, MemoryListResponse, MemoryTab } from "@matrix-os/contracts";
import { ws5HttpStatus } from "../chat/use-chat-branching.js";
import type { MemoryClient } from "./memory-client.js";
import { MEMORY_COPY } from "./memory-copy.js";

export type MemoryViewTab = Exclude<MemoryTab, "rabbits">;
export interface MemoryConflict { id: string; mine: string; theirs: MemoryItem }
export interface PendingForget { item: MemoryItem; revision: number; expiresAt: number }
/** A save that failed: the saved row is shown again and the owner's text reopens for an explicit retry. */
export interface FailedEdit { id: string; content: string; attempt: number }
const MAX_PENDING_FORGET_IDS = 200;
/** Rows that can hold a kept draft or an open conflict at once; the oldest entry goes first past this. */
const MAX_PENDING_ROWS = 50;
function withRow<T>(rows: Readonly<Record<string, T>>, id: string, value: T): Record<string, T> {
  const { [id]: _replaced, ...rest } = rows;
  const keys = Object.keys(rest);
  const kept = keys.length >= MAX_PENDING_ROWS ? Object.fromEntries(keys.slice(keys.length - MAX_PENDING_ROWS + 1).map((key) => [key, rest[key]!])) : rest;
  return { ...kept, [id]: value };
}
function withoutRow<T>(rows: Readonly<Record<string, T>>, id: string): Record<string, T> {
  if (!(id in rows)) return rows as Record<string, T>;
  const { [id]: _removed, ...rest } = rows;
  return rest;
}
/** The server's short error code (`conflict`, `duplicate`, ...) from either transport shape. */
function memoryErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const direct = (error as { code?: unknown; detail?: unknown }).code ?? (error as { detail?: unknown }).detail;
  if (typeof direct === "string") return direct;
  const nested = (error as { body?: { error?: { code?: unknown } } }).body?.error?.code;
  return typeof nested === "string" ? nested : undefined;
}
const isRevisionConflict = (cause: unknown) => ws5HttpStatus(cause) === 409 && (memoryErrorCode(cause) ?? "conflict") === "conflict";

/** Skeletons only after this delay, so a fast load never flashes one (quality bar §8). */
export const MEMORY_SKELETON_DELAY_MS = 150;
export const MEMORY_UNDO_MS = 5_000;

function newRequestId(): string { return `req_mem_${globalThis.crypto.randomUUID().replaceAll("-", "")}`; }

/**
 * Memory view state (L12.1, L12.4). Edits, pins and forgets apply at once and reconcile with the server's revision.
 * A 409 keeps the user's text visible with Keep mine / Use theirs; local state clears only after the server confirms.
 */
export function useMemoryView(client: MemoryClient) {
  const [tab, setTab] = useState<MemoryViewTab>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<MemoryListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  /** Open conflicts and kept drafts, one per memory id, so a failure on one row never replaces another row's. */
  const [conflicts, setConflicts] = useState<Record<string, MemoryConflict>>({});
  const [pendingForget, setPendingForget] = useState<PendingForget | null>(null);
  const [failedEdits, setFailedEdits] = useState<Record<string, FailedEdit>>({});
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  /** A Forget keeps its request id until its outcome is known, so a retry after a lost response is recognized. */
  const forgetIds = useRef(new Map<string, string>());
  /**
   * The latest mutation per row and kind: text (save, Keep mine) and pin are tracked apart, so a late response never
   * overwrites a newer one of its kind, and a pin never cancels a text save.
   */
  const pendingSaves = useRef(new Map<string, symbol>());
  /** Rows whose text save is in flight: a pin result there updates only `pinned`, keeping the owner's new text. */
  const savingText = useRef(new Set<string>());
  /** The tab and search the loaded page belongs to; Show more uses its cursor only for that same view. */
  const loadedView = useRef<string | null>(null);
  const viewKey = `${tab}\u0000${query.trim()}`;

  const beginRowMutation = useCallback((id: string, kind: "text" | "pin" = "text") => {
    const saves = pendingSaves.current;
    const key = `${kind}:${id}`;
    const token = Symbol();
    saves.delete(key);
    saves.set(key, token);
    // Tokens stay until a newer mutation of the row replaces them or the cap evicts the oldest row.
    if (saves.size > MAX_PENDING_ROWS * 2) saves.delete(saves.keys().next().value!);
    return { latest: () => saves.get(key) === token };
  }, []);

  useEffect(() => {
    const current = ++generation.current;
    const key = `${tab}\u0000${query.trim()}`;
    loadedView.current = null;
    setLoading(true);
    setError(null);
    const skeleton = setTimeout(() => { if (generation.current === current) setShowSkeleton(true); }, MEMORY_SKELETON_DELAY_MS);
    client.list({ tab, ...(query.trim() ? { q: query.trim() } : {}), limit: 100 })
      .then((next) => { if (generation.current === current) { loadedView.current = key; setPage(next); } })
      .catch((cause: unknown) => {
        if (generation.current !== current) return;
        console.warn("[memory] List failed:", cause instanceof Error ? cause.name : "UnknownError");
        setError(MEMORY_COPY.loadFailed);
      })
      .finally(() => {
        clearTimeout(skeleton);
        if (generation.current === current) { setLoading(false); setShowSkeleton(false); }
      });
    return () => { clearTimeout(skeleton); };
  }, [client, tab, query, reload]);

  useEffect(() => {
    if (!pendingForget) return;
    const timer = setTimeout(() => setPendingForget(null), Math.max(0, pendingForget.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [pendingForget]);

  const replaceItem = useCallback((item: MemoryItem) => {
    setPage((current) => current ? { ...current, items: current.items.map((row) => row.id === item.id ? item : row) } : current);
  }, []);

  /**
   * Re-reads the current tab after a write so counts and filtered rows match the saved state, without a skeleton.
   * `since` is the view generation the write started in; a refresh for a view that has since changed is dropped.
   */
  const refreshQuietly = useCallback((since?: number) => {
    const current = since ?? generation.current;
    if (generation.current !== current) return;
    // Counts and filters only: loaded pages (and any row being edited) stay as they are.
    client.list({ tab, ...(query.trim() ? { q: query.trim() } : {}), limit: 1 })
      .then((next) => {
        if (generation.current !== current) return;
        setPage((value) => value ? { ...value, counts: next.counts, suggestedCount: next.suggestedCount, paused: next.paused,
          items: tab === "pinned" ? value.items.filter((row) => row.pinned) : value.items } : next);
      })
      .catch((cause: unknown) => { console.warn("[memory] Refresh failed:", cause instanceof Error ? cause.name : "UnknownError"); });
  }, [client, tab, query]);

  const loadMore = useCallback(async () => {
    const cursor = page?.nextCursor;
    // The cursor belongs to the loaded view; while another tab or search loads, there is nothing more to show yet.
    if (!cursor || loadingMore || loadedView.current !== viewKey) return;
    const current = generation.current;
    setLoadingMore(true);
    try {
      const next = await client.list({ tab, ...(query.trim() ? { q: query.trim() } : {}), limit: 100, cursor });
      if (generation.current !== current) return;
      setPage((value) => {
        if (!value) return next;
        const seen = new Set(value.items.map((row) => row.id));
        const { nextCursor: _previous, ...rest } = value;
        return { ...rest, items: [...value.items, ...next.items.filter((row) => !seen.has(row.id))], ...(next.nextCursor ? { nextCursor: next.nextCursor } : {}) };
      });
    } catch (cause: unknown) {
      console.warn("[memory] Load more failed:", cause instanceof Error ? cause.name : "UnknownError");
      setActionError(MEMORY_COPY.loadFailed);
    } finally {
      setLoadingMore(false);
    }
  }, [client, tab, query, viewKey, page?.nextCursor, loadingMore]);

  /** The server's current version of one memory, read by id (any page); null when it no longer exists. */
  const fetchTheirs = useCallback(async (id: string): Promise<MemoryItem | null> => {
    try {
      return await client.get(id);
    } catch (cause: unknown) {
      if (ws5HttpStatus(cause) === 404) return null;
      throw cause;
    }
  }, [client]);

  const edit = useCallback(async (item: MemoryItem, content: string) => {
    setActionError(null);
    const { latest } = beginRowMutation(item.id);
    // Only this row's pending state: another row's failed draft or open conflict stays as it is.
    setFailedEdits((rows) => withoutRow(rows, item.id));
    replaceItem({ ...item, content });
    savingText.current.add(item.id);
    try {
      let saved: MemoryItem;
      try {
        saved = await client.update(item.id, { baseRevision: item.revision, content });
      } catch (cause: unknown) {
        if (!latest() || !isRevisionConflict(cause)) throw cause;
        const theirs = await fetchTheirs(item.id).catch((reason: unknown) => {
          console.warn("[memory] Conflict reload failed:", reason instanceof Error ? reason.name : "UnknownError");
          return null;
        });
        if (!latest()) return;
        // Only the pin or metadata moved (often the owner's own pin): the text this edit replaced is unchanged, so
        // save it on the newer revision instead of reporting a conflict.
        if (!theirs || theirs.content !== item.content) {
          if (theirs) { setConflicts((rows) => withRow(rows, item.id, { id: item.id, mine: content, theirs })); return; }
          throw cause;
        }
        saved = await client.update(item.id, { baseRevision: theirs.revision, content });
      }
      if (!latest()) return;
      replaceItem(saved);
      setConflicts((rows) => withoutRow(rows, item.id));
    } catch (cause: unknown) {
      if (!latest()) return;
      if (isRevisionConflict(cause)) {
        const theirs = await fetchTheirs(item.id).catch((reason: unknown) => {
          console.warn("[memory] Conflict reload failed:", reason instanceof Error ? reason.name : "UnknownError");
          return null;
        });
        if (!latest()) return;
        if (theirs) { setConflicts((rows) => withRow(rows, item.id, { id: item.id, mine: content, theirs })); return; }
      }
      // Show the saved row again and reopen the owner's text, so the same text can be saved again.
      replaceItem(item);
      setFailedEdits((rows) => withRow(rows, item.id, { id: item.id, content, attempt: (rows[item.id]?.attempt ?? 0) + 1 }));
      setActionError(memoryErrorCode(cause) === "duplicate" ? MEMORY_COPY.duplicate : MEMORY_COPY.saveFailed);
    } finally {
      if (latest()) savingText.current.delete(item.id);
    }
  }, [client, beginRowMutation, fetchTheirs, replaceItem]);

  const resolveConflict = useCallback(async (id: string, choice: "mine" | "theirs") => {
    const conflict = conflicts[id];
    if (!conflict) return;
    const { latest } = beginRowMutation(id);
    if (choice === "theirs") { replaceItem(conflict.theirs); setConflicts((rows) => withoutRow(rows, id)); return; }
    try {
      const saved = await client.update(id, { baseRevision: conflict.theirs.revision, content: conflict.mine });
      if (!latest()) return;
      replaceItem(saved);
      setConflicts((rows) => withoutRow(rows, id));
    } catch (cause: unknown) {
      console.warn("[memory] Keep mine failed:", cause instanceof Error ? cause.name : "UnknownError");
      if (!latest()) return;
      if (isRevisionConflict(cause)) {
        // Changed again meanwhile: offer the newest version, still keeping the owner's text.
        const theirs = await fetchTheirs(id).catch((reason: unknown) => {
          console.warn("[memory] Conflict reload failed:", reason instanceof Error ? reason.name : "UnknownError");
          return null;
        });
        if (!latest()) return;
        if (theirs) { setConflicts((rows) => withRow(rows, id, { ...conflict, theirs })); return; }
      }
      setActionError(memoryErrorCode(cause) === "duplicate" ? MEMORY_COPY.duplicate : MEMORY_COPY.saveFailed);
    }
  }, [client, beginRowMutation, conflicts, fetchTheirs, replaceItem]);

  const togglePin = useCallback(async (item: MemoryItem) => {
    setActionError(null);
    const { latest } = beginRowMutation(item.id, "pin");
    const started = generation.current;
    const pinned = !item.pinned;
    // While the row's text is saving, a pin result carries only `pinned`; the text save settles the rest.
    const applyPin = (saved: MemoryItem) => {
      if (!savingText.current.has(item.id)) { replaceItem(saved); return; }
      setPage((current) => current ? { ...current, items: current.items.map((row) => row.id === item.id ? { ...row, pinned: saved.pinned } : row) } : current);
    };
    setPage((current) => current ? { ...current, items: current.items.map((row) => row.id === item.id ? { ...row, pinned } : row) } : current);
    try {
      let saved: MemoryItem;
      try {
        saved = await client.update(item.id, { baseRevision: item.revision, pinned });
      } catch (cause: unknown) {
        if (!latest() || !isRevisionConflict(cause) || memoryErrorCode(cause) === "limit") throw cause;
        // Pinning never changes the text, so a newer revision (an edit here or elsewhere) is not a conflict for it:
        // apply the pin once more on the row as it is now.
        const current = await fetchTheirs(item.id);
        if (!current) throw cause;
        saved = current.pinned === pinned ? current : await client.update(item.id, { baseRevision: current.revision, pinned });
      }
      if (latest()) applyPin(saved);
      refreshQuietly(started);
    } catch (cause: unknown) {
      if (!latest()) { refreshQuietly(started); return; }
      setPage((current) => current ? { ...current, items: current.items.map((row) => row.id === item.id ? { ...row, pinned: item.pinned } : row) } : current);
      const capped = ws5HttpStatus(cause) === 409 && !item.pinned && memoryErrorCode(cause) === "limit";
      // Only the pin cap says "Unpin one first"; a stale revision (changed in another window) is a plain retry.
      setActionError(capped ? MEMORY_COPY.pinLimit : MEMORY_COPY.saveFailed);
      if (capped) refreshQuietly(started);
      else if (isRevisionConflict(cause)) {
        // Refresh only this row, so rows loaded with Show more and any open edit stay as they are.
        client.get(item.id).then((current) => { if (latest()) applyPin(current); }).catch((reason: unknown) => {
          console.warn("[memory] Row refresh failed:", reason instanceof Error ? reason.name : "UnknownError");
        });
      }
    }
  }, [client, beginRowMutation, fetchTheirs, replaceItem, refreshQuietly]);

  const forget = useCallback(async (item: MemoryItem, suppress: boolean) => {
    setActionError(null);
    const ids = forgetIds.current;
    // The request id belongs to one choice: retrying with "don't learn it again" is a different request.
    const key = `${item.id}:${suppress ? "suppress" : "plain"}`;
    const clientRequestId = ids.get(key) ?? newRequestId();
    ids.set(key, clientRequestId);
    if (ids.size > MAX_PENDING_FORGET_IDS) ids.delete(ids.keys().next().value!);
    const started = generation.current;
    try {
      const result = await client.forget(item.id, { baseRevision: item.revision, suppress, clientRequestId });
      ids.delete(key);
      setPage((current) => current ? { ...current, items: current.items.filter((row) => row.id !== item.id) } : current);
      setPendingForget({ item, revision: result.revision, expiresAt: Date.now() + MEMORY_UNDO_MS });
      refreshQuietly(started);
    } catch (cause: unknown) {
      console.warn("[memory] Forget failed:", cause instanceof Error ? cause.name : "UnknownError");
      const status = ws5HttpStatus(cause);
      if (status !== undefined && status < 500) { ids.delete(key); refreshQuietly(started); }
      setActionError(MEMORY_COPY.forgetFailed);
    }
  }, [client, refreshQuietly]);

  const undoForget = useCallback(async () => {
    const pending = pendingForget;
    if (!pending) return;
    try {
      await client.restore(pending.item.id, pending.revision);
      setPendingForget((current) => current === pending ? null : current);
      setReload((value) => value + 1);
    } catch (cause: unknown) {
      // Keep Undo while its window is open, so a brief failure can be retried.
      console.warn("[memory] Undo forget failed:", cause instanceof Error ? cause.name : "UnknownError");
      setActionError(MEMORY_COPY.saveFailed);
    }
  }, [client, pendingForget]);

  const setPaused = useCallback(async (paused: boolean) => {
    setActionError(null);
    try {
      const current = await client.settings.get();
      await client.settings.set({ baseRevision: current.revision, paused });
      setPage((value) => value ? { ...value, paused } : value);
    } catch (cause: unknown) {
      console.warn("[memory] Pause failed:", cause instanceof Error ? cause.name : "UnknownError");
      setActionError(MEMORY_COPY.saveFailed);
    }
  }, [client]);

  return {
    tab, setTab, query, setQuery, page, loading, showSkeleton, error, actionError, conflicts, pendingForget, failedEdits,
    loadingMore, loadMore, retry: () => setReload((value) => value + 1), edit, resolveConflict, togglePin, forget, undoForget, setPaused,
  };
}
