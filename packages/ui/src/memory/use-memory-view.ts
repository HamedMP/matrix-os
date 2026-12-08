import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoryItem, MemoryListResponse, MemoryTab } from "@matrix-os/contracts";
import { ws5HttpStatus } from "../chat/use-chat-branching.js";
import type { MemoryClient } from "./memory-client.js";
import { MEMORY_COPY } from "./memory-copy.js";

export type MemoryViewTab = Exclude<MemoryTab, "rabbits">;
export interface MemoryConflict { id: string; mine: string; theirs: MemoryItem }
export interface PendingForget { item: MemoryItem; revision: number; expiresAt: number }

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
  const [conflict, setConflict] = useState<MemoryConflict | null>(null);
  const [pendingForget, setPendingForget] = useState<PendingForget | null>(null);
  const [reload, setReload] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    const skeleton = setTimeout(() => { if (generation.current === current) setShowSkeleton(true); }, MEMORY_SKELETON_DELAY_MS);
    client.list({ tab, ...(query.trim() ? { q: query.trim() } : {}), limit: 100 })
      .then((next) => { if (generation.current === current) setPage(next); })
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

  const fetchTheirs = useCallback(async (id: string): Promise<MemoryItem | null> => {
    const fresh = await client.list({ tab: "all", limit: 100 });
    return fresh.items.find((row) => row.id === id) ?? null;
  }, [client]);

  const edit = useCallback(async (item: MemoryItem, content: string) => {
    setActionError(null);
    replaceItem({ ...item, content });
    try {
      replaceItem(await client.update(item.id, { baseRevision: item.revision, content }));
      setConflict(null);
    } catch (cause: unknown) {
      if (ws5HttpStatus(cause) === 409) {
        const theirs = await fetchTheirs(item.id).catch((reason: unknown) => {
          console.warn("[memory] Conflict reload failed:", reason instanceof Error ? reason.name : "UnknownError");
          return null;
        });
        if (theirs) { setConflict({ id: item.id, mine: content, theirs }); return; }
      }
      replaceItem({ ...item, content });
      setActionError(MEMORY_COPY.saveFailed);
    }
  }, [client, fetchTheirs, replaceItem]);

  const resolveConflict = useCallback(async (choice: "mine" | "theirs") => {
    if (!conflict) return;
    if (choice === "theirs") { replaceItem(conflict.theirs); setConflict(null); return; }
    try {
      replaceItem(await client.update(conflict.id, { baseRevision: conflict.theirs.revision, content: conflict.mine }));
      setConflict(null);
    } catch (cause: unknown) {
      console.warn("[memory] Keep mine failed:", cause instanceof Error ? cause.name : "UnknownError");
      setActionError(MEMORY_COPY.saveFailed);
    }
  }, [client, conflict, replaceItem]);

  const togglePin = useCallback(async (item: MemoryItem) => {
    setActionError(null);
    replaceItem({ ...item, pinned: !item.pinned });
    try {
      replaceItem(await client.update(item.id, { baseRevision: item.revision, pinned: !item.pinned }));
    } catch (cause: unknown) {
      replaceItem(item);
      setActionError(ws5HttpStatus(cause) === 409 && !item.pinned ? MEMORY_COPY.pinLimit : MEMORY_COPY.saveFailed);
      if (ws5HttpStatus(cause) === 409) setReload((value) => value + 1);
    }
  }, [client, replaceItem]);

  const forget = useCallback(async (item: MemoryItem, suppress: boolean) => {
    setActionError(null);
    try {
      const result = await client.forget(item.id, { baseRevision: item.revision, suppress, clientRequestId: newRequestId() });
      setPage((current) => current ? { ...current, items: current.items.filter((row) => row.id !== item.id),
        counts: { ...current.counts, all: Math.max(0, current.counts.all - 1) } } : current);
      setPendingForget({ item, revision: result.revision, expiresAt: Date.now() + MEMORY_UNDO_MS });
    } catch (cause: unknown) {
      console.warn("[memory] Forget failed:", cause instanceof Error ? cause.name : "UnknownError");
      setActionError(MEMORY_COPY.forgetFailed);
    }
  }, [client]);

  const undoForget = useCallback(async () => {
    const pending = pendingForget;
    if (!pending) return;
    setPendingForget(null);
    try {
      await client.restore(pending.item.id, pending.revision);
      setReload((value) => value + 1);
    } catch (cause: unknown) {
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
    tab, setTab, query, setQuery, page, loading, showSkeleton, error, actionError, conflict, pendingForget,
    retry: () => setReload((value) => value + 1), edit, resolveConflict, togglePin, forget, undoForget, setPaused,
  };
}
