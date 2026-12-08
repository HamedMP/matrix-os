/**
 * The app side of the office home (spec 2788 HOME-1, HOME-2): whether the new
 * home is on, and the Recent/Pinned state with optimistic, revision-checked
 * pins. Apps reach the gateway only through `MatrixOS.officeHome`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MatrixOSOfficeHome, OfficeHomeCounts, OfficeHomeItem, OfficeHomeThumbnail } from "../../matrix-os";
import { withPendingPins, type PendingPin } from "./home-model";

/** The gateway's pin cap (`OFFICE_HOME_MAX_PINNED` in @matrix-os/contracts/office-home); a pin past it answers `limit`. */
export const OFFICE_HOME_MAX_PINNED = 400;

/** The WS-2 bridge snapshot of the program flags (spec 2773 A2), when the host provides it. */
interface FeatureSnapshotBridge {
  features?: { office_v2?: boolean | null };
  onFeaturesChange?: (listener: () => void) => () => void;
}

export interface OfficeHomeBridge extends FeatureSnapshotBridge {
  officeHome?: MatrixOSOfficeHome;
}

/** Undecided (`null`) and off both render the shipped start screen. */
export type OfficeHomeFlag = boolean | null;

function readFlag(bridge: OfficeHomeBridge | undefined): OfficeHomeFlag | "probe" {
  if (bridge?.features && "office_v2" in bridge.features) return bridge.features.office_v2 ?? null;
  if (!bridge?.officeHome) return false;
  // swarm-stub: MatrixOS.features from WS-2. Until the host provides the
  // snapshot, the gateway's own gate decides: the home is on only when the
  // office home routes answer.
  return "probe";
}

function isUnavailable(error: unknown): boolean {
  return error instanceof Error && error.name === "OfficeHomeBridgeError";
}

/**
 * `studio_v2 && studio_v2_office`, as the host resolved it. Re-reads on
 * `onFeaturesChange`, so the home swaps without a reload; the app keeps its
 * open document because only the start view depends on this.
 */
export function useOfficeHomeFlag(bridge: OfficeHomeBridge | undefined): OfficeHomeFlag {
  // Bumped on `onFeaturesChange` only to re-render; the flag is re-read below.
  const [, setVersion] = useState(0);
  const [probed, setProbed] = useState<OfficeHomeFlag>(null);
  useEffect(() => {
    if (!bridge?.onFeaturesChange) return undefined;
    return bridge.onFeaturesChange(() => setVersion((value) => value + 1));
  }, [bridge]);
  const read = readFlag(bridge);
  // An app that stays open asks again when its window comes back (focus or visible), so a kill
  // switched on meanwhile reaches it without a reload.
  const [recheck, setRecheck] = useState(0);
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const again = () => { if (typeof document === "undefined" || document.visibilityState !== "hidden") setRecheck((value) => value + 1); };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => { window.removeEventListener("focus", again); document.removeEventListener("visibilitychange", again); };
  }, []);
  // A positive snapshot is also checked with the gateway: its kill switch (MATRIX_OFFICE_HOME=0)
  // or server-side flag answers `unavailable`, and the app goes back to its shipped screens.
  useEffect(() => {
    if ((read !== "probe" && read !== true) || !bridge?.officeHome) return undefined;
    let live = true;
    bridge.officeHome.enabled().then(
      () => { if (live) setProbed(true); },
      (error: unknown) => {
        if (!isUnavailable(error)) console.warn("[office-home] probe failed", error instanceof Error ? error.name : "UnknownError");
        // Only the gateway's explicit `unavailable` overrides a positive snapshot; a network hiccup does not.
        if (live) setProbed(read === true && !isUnavailable(error) ? true : false);
      },
    );
    return () => { live = false; };
  }, [bridge, read, recheck]);
  if (read === "probe") return probed;
  // While the gateway answers, a positive snapshot stays on (no flash of the old screen).
  if (read === true) return probed === false ? false : true;
  return read;
}

export interface OfficeHomeState {
  /** The bridge the state reads, for per-card requests such as thumbnails. */
  officeHome: MatrixOSOfficeHome | undefined;
  status: "loading" | "ready" | "error";
  items: OfficeHomeItem[];
  pinned: OfficeHomeItem[];
  counts: OfficeHomeCounts | null;
  asOf: string | null;
  /** Ids whose pin conflicted with a change made elsewhere: the owner's choice stays visible until resolved. */
  conflicts: string[];
  reload: () => void;
  /** Whether Recent or Pinned has another page on the server. */
  hasMore: { recent: boolean; pinned: boolean };
  loadMore: (view: "recent" | "pinned") => void;
  /** Ids with a pin request in flight; their pin button waits. */
  pinPending: string[];
  togglePin: (item: OfficeHomeItem) => void;
  /** Keep the owner's choice after a conflict: re-apply it on the server's current revision. */
  keepMine: (id: string) => void;
  /** Drop the owner's choice after a conflict and show the server's state. */
  useTheirs: (id: string) => void;
  /** Removes from Recent at once; the server confirms, then an Undo stays offered for {@link UNDO_WINDOW_MS}. */
  remove: (item: OfficeHomeItem) => void;
  /** The last removal the owner can still undo. */
  removed: OfficeHomeItem | null;
  /** Why a remove or its undo failed (the list was reloaded from the server), or null. */
  removeFailed: string | null;
  undoRemove: () => void;
  dismissRemoved: () => void;
}

/** How long Undo is offered after a removal (spec 2788 §4 Coyote time). */
export const UNDO_WINDOW_MS = 5_000;

/** The home cache kept in memory per app, so a reopened home paints in one frame and then reconciles (spec §4). */
const memory = new Map<string, { items: OfficeHomeItem[]; pinned: OfficeHomeItem[]; counts: OfficeHomeCounts; asOf: string }>();
const MEMORY_MAX = 4;

/** Pages the server reads at most to find one row: the whole 500-row home at 50 a page, per view. */
const FIND_ROW_MAX_PAGES = Math.ceil(500 / 50);

/** The row's current server state from Pinned, then Recent, or null when it is not on the home. */
async function findCurrentRow(officeHome: MatrixOSOfficeHome, id: string): Promise<OfficeHomeItem | null> {
  for (const view of ["pinned", "recent"] as const) {
    let cursor: string | undefined;
    for (let page = 0; page < FIND_ROW_MAX_PAGES; page++) {
      const reply = await officeHome.list({ view, limit: 50, ...(cursor ? { cursor } : {}) });
      const found = reply.items.find((entry) => entry.id === id);
      if (found) return found;
      if (!reply.nextCursor) break;
      cursor = reply.nextCursor;
    }
  }
  return null;
}

export function useOfficeHome(officeHome: MatrixOSOfficeHome | undefined, cacheKey: string, now: () => Date = () => new Date()): OfficeHomeState {
  const cached = memory.get(cacheKey);
  const [status, setStatus] = useState<OfficeHomeState["status"]>(cached ? "ready" : "loading");
  const [items, setItems] = useState<OfficeHomeItem[]>(cached?.items ?? []);
  const [pinnedServer, setPinnedServer] = useState<OfficeHomeItem[]>(cached?.pinned ?? []);
  const [counts, setCounts] = useState<OfficeHomeCounts | null>(cached?.counts ?? null);
  const [asOf, setAsOf] = useState<string | null>(cached?.asOf ?? null);
  const [pending, setPending] = useState<PendingPin[]>([]);
  /** Why the last remove, undo or pin failed, shown in the undo bar; null when nothing failed. */
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  // Next pages of Recent and Pinned (keyset cursors from the server); null when there are no more.
  const [cursors, setCursors] = useState<{ recent: string | null; pinned: string | null }>({ recent: null, pinned: null });
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  useEffect(() => {
    if (!officeHome) { setStatus("error"); return; }
    let current = true;
    Promise.all([officeHome.list({ view: "recent", limit: 24 }), officeHome.list({ view: "pinned", limit: 24 })]).then(
      ([recent, pinned]) => {
        if (!current) return;
        setItems(recent.items); setPinnedServer(pinned.items); setCounts(recent.counts); setAsOf(recent.asOf); setStatus("ready");
        setCursors({ recent: recent.nextCursor, pinned: pinned.nextCursor });
        memory.delete(cacheKey);
        memory.set(cacheKey, { items: recent.items, pinned: pinned.items, counts: recent.counts, asOf: recent.asOf });
        while (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value as string);
      },
      (error: unknown) => {
        console.warn("[office-home] list failed", error instanceof Error ? error.name : "UnknownError");
        // Cached rows stay visible (marked stale by `asOf`); only a cold load shows the error.
        if (current) setStatus((previous) => (previous === "ready" ? "ready" : "error"));
      },
    );
    return () => { current = false; };
  }, [officeHome, cacheKey, generation]);

  const reload = useCallback(() => setGeneration((value) => value + 1), []);

  /** Appends the next page of Recent or Pinned. */
  const loadMore = useCallback((view: "recent" | "pinned") => {
    const cursor = cursors[view];
    if (!officeHome || cursor === null) return;
    officeHome.list({ view, limit: 24, cursor }).then(
      (reply) => {
        if (!live.current) return;
        const append = (list: OfficeHomeItem[]) => mergeById(list, reply.items.filter((item) => !list.some((entry) => entry.id === item.id)));
        if (view === "recent") setItems((list) => [...list, ...reply.items.filter((item) => !list.some((entry) => entry.id === item.id))]);
        else setPinnedServer((list) => append(list));
        setCursors((value) => ({ ...value, [view]: reply.nextCursor }));
      },
      (error: unknown) => console.warn("[office-home] next page failed", error instanceof Error ? error.name : "UnknownError"),
    );
  }, [officeHome, cursors]);

  const sendPin = useCallback((item: OfficeHomeItem, pinned: boolean) => {
    if (!officeHome) return;
    const wasPinned = item.pinnedAt !== null;
    setPending((list) => [...list.filter((entry) => entry.id !== item.id), { id: item.id, pinned, conflict: false }]);
    officeHome.pin({ id: item.id, pinned, baseRevision: item.revision }).then(
      ({ item: saved }) => {
        if (!live.current) return;
        setItems((list) => list.map((entry) => (entry.id === saved.id ? saved : entry)));
        setPinnedServer((list) => (saved.pinnedAt ? [saved, ...list.filter((entry) => entry.id !== saved.id)] : list.filter((entry) => entry.id !== saved.id)));
        // The count follows the row's actual change, so re-pinning an already pinned row adds nothing.
        const delta = (saved.pinnedAt !== null ? 1 : 0) - (wasPinned ? 1 : 0);
        setCounts((value) => (value && value.pinned !== null ? { ...value, pinned: Math.max(0, value.pinned + delta) } : value));
        setPending((list) => list.filter((entry) => entry.id !== saved.id));
      },
      (error: unknown) => {
        if (!live.current) return;
        const code = (error as { code?: string } | null)?.code;
        if (code === "conflict") {
          setPending((list) => list.map((entry) => (entry.id === item.id ? { ...entry, conflict: true } : entry)));
          return;
        }
        console.warn("[office-home] pin failed", error instanceof Error ? error.name : "UnknownError");
        setPending((list) => list.filter((entry) => entry.id !== item.id));
        // The gateway's pin cap: a retry cannot work until the owner unpins a file, so say so.
        if (code === "limit") setRemoveError(`You can pin up to ${OFFICE_HOME_MAX_PINNED} files. Unpin one first.`);
      },
    );
  }, [officeHome]);

  const all = useMemo(() => mergeById(items, pinnedServer), [items, pinnedServer]);
  // One pin request per item at a time: a second click waits for the first answer instead of racing it.
  const togglePin = useCallback((item: OfficeHomeItem) => {
    if (pending.some((entry) => entry.id === item.id && !entry.conflict)) return;
    sendPin(item, item.pinnedAt === null);
  }, [sendPin, pending]);

  // One resolution token per conflicted row: a newer choice (use theirs, or keep mine again)
  // invalidates a keep mine still looking the row up. Entries go when the conflict is resolved.
  const resolutions = useRef(new Map<string, number>());
  const nextResolution = (id: string): number => {
    const token = (resolutions.current.get(id) ?? 0) + 1;
    resolutions.current.set(id, token);
    return token;
  };

  const keepMine = useCallback((id: string) => {
    const choice = pending.find((entry) => entry.id === id);
    if (!choice || !officeHome) return;
    const token = nextResolution(id);
    // Read the server's current revision, then re-apply the owner's choice on it. The row can
    // be on any page (reached through Show more), so read Pinned, then Recent, page by page.
    void findCurrentRow(officeHome, id).then((fresh) => {
      if (!live.current || resolutions.current.get(id) !== token) return;
      resolutions.current.delete(id);
      if (fresh) { sendPin(fresh, choice.pinned); return; }
      setPending((list) => list.filter((entry) => entry.id !== id));
      setRemoveError("Couldn't pin · No longer on your home");
      reload();
    }, (error: unknown) => console.warn("[office-home] reread failed", error instanceof Error ? error.name : "UnknownError"));
  }, [pending, officeHome, sendPin, reload]);

  const useTheirs = useCallback((id: string) => {
    // Cancels a keep mine still in flight for this row.
    nextResolution(id);
    resolutions.current.delete(id);
    setPending((list) => list.filter((entry) => entry.id !== id));
    reload();
  }, [reload]);

  const [removed, setRemoved] = useState<{ item: OfficeHomeItem; revision: number } | null>(null);
  const remove = useCallback((item: OfficeHomeItem) => {
    if (!officeHome) return;
    // Optimistic: the card goes at once; a failure puts it back and says so.
    setItems((list) => list.filter((entry) => entry.id !== item.id));
    setPinnedServer((list) => list.filter((entry) => entry.id !== item.id));
    officeHome.remove({ id: item.id, baseRevision: item.revision }).then(
      ({ revision }) => {
        if (!live.current) return;
        setRemoved({ item, revision });
        // The server stops counting a removed row as pinned; Undo reloads the count.
        if (item.pinnedAt !== null) setCounts((value) => (value && value.pinned !== null ? { ...value, pinned: Math.max(0, value.pinned - 1) } : value));
      },
      (error: unknown) => {
        console.warn("[office-home] remove failed", error instanceof Error ? error.name : "UnknownError");
        if (!live.current) return;
        setRemoveError("Couldn't remove · Your list was refreshed");
        reload();
      },
    );
  }, [officeHome, reload]);
  useEffect(() => {
    if (!removed) return undefined;
    const timer = setTimeout(() => setRemoved(null), UNDO_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [removed]);
  const undoRemove = useCallback(() => {
    if (!removed || !officeHome) return;
    const { item, revision } = removed;
    setRemoved(null);
    officeHome.restore({ id: item.id, baseRevision: revision }).then(
      () => { if (live.current) reload(); },
      (error: unknown) => {
        console.warn("[office-home] undo failed", error instanceof Error ? error.name : "UnknownError");
        const conflict = (error as { code?: string } | null)?.code === "conflict";
        if (live.current) { setRemoveError(conflict ? "Couldn't undo · Changed elsewhere" : "Couldn't undo · Try again"); reload(); }
      },
    );
  }, [removed, officeHome, reload]);
  const dismissRemoved = useCallback(() => { setRemoved(null); setRemoveError(null); }, []);

  const at = now();
  const visible = withPendingPins(items, pending, at);
  const pinned = withPendingPins(all, pending, at).filter((item) => item.pinnedAt !== null)
    .sort((a, b) => (b.pinnedAt as string).localeCompare(a.pinnedAt as string));
  const pendingPinDelta = pending.reduce((sum, entry) => {
    const base = all.find((item) => item.id === entry.id);
    if (!base) return sum;
    return sum + (entry.pinned && base.pinnedAt === null ? 1 : !entry.pinned && base.pinnedAt !== null ? -1 : 0);
  }, 0);
  const shownCounts = counts && counts.pinned !== null ? { ...counts, pinned: Math.max(0, counts.pinned + pendingPinDelta) } : counts;
  return {
    officeHome, status, items: visible, pinned, counts: shownCounts, asOf,
    conflicts: pending.filter((entry) => entry.conflict).map((entry) => entry.id),
    reload, togglePin, keepMine, useTheirs, remove,
    hasMore: { recent: cursors.recent !== null, pinned: cursors.pinned !== null }, loadMore,
    pinPending: pending.filter((entry) => !entry.conflict).map((entry) => entry.id),
    removed: removed?.item ?? null, removeFailed: removeError, undoRemove, dismissRemoved,
  };
}

function mergeById(a: readonly OfficeHomeItem[], b: readonly OfficeHomeItem[]): OfficeHomeItem[] {
  const byId = new Map<string, OfficeHomeItem>();
  for (const item of [...b, ...a]) byId.set(item.id, item);
  return [...byId.values()];
}

/** Test seam: forget the in-memory home cache. */
export function clearOfficeHomeMemory(): void {
  memory.clear();
  thumbnailMemory.clear();
  thumbnailsInFlight.clear();
}

/** Thumbnails kept in memory per app session, least recently used first out. */
const THUMBNAIL_MEMORY_MAX = 96;
const thumbnailMemory = new Map<string, OfficeHomeThumbnail>();
/** Thumbnails being fetched now, across effect restarts, so no file is requested twice at once. */
const thumbnailsInFlight = new Set<string>();
/** Thumbnail requests in flight at once, so a home of 24 cards never floods the bridge (it admits 4 per app). */
const THUMBNAIL_CONCURRENCY = 2;

function thumbnailKey(item: OfficeHomeItem): string {
  return `${item.app}\u0000${item.path}\u0000${item.lastEditedAt ?? ""}\u0000${item.revision}`;
}

/**
 * Skeleton thumbnails for the given items, fetched a few at a time and kept
 * in memory. A failed thumbnail stays null and the card shows a plain page.
 */
export function useThumbnails(officeHome: MatrixOSOfficeHome | undefined, items: readonly OfficeHomeItem[]): Record<string, OfficeHomeThumbnail | null> {
  const [, setVersion] = useState(0);
  // The work list as a string, so the effect re-runs only when what is missing changes.
  const missing = JSON.stringify(items.filter((item) => item.state === "ok").slice(0, 32)
    .filter((item) => !thumbnailMemory.has(thumbnailKey(item)) && !thumbnailsInFlight.has(thumbnailKey(item))).map((item) => [thumbnailKey(item), item.path]));
  useEffect(() => {
    const queue = JSON.parse(missing) as Array<[string, string]>;
    if (!officeHome || queue.length === 0) return undefined;
    let live = true;
    const worker = async () => {
      for (let next = queue.shift(); next && live; next = queue.shift()) {
        const [key, path] = next;
        if (thumbnailsInFlight.has(key) || thumbnailMemory.has(key)) continue;
        thumbnailsInFlight.add(key);
        try {
          const { thumbnail } = await officeHome.thumbnail(path);
          thumbnailMemory.delete(key);
          thumbnailMemory.set(key, thumbnail);
          while (thumbnailMemory.size > THUMBNAIL_MEMORY_MAX) thumbnailMemory.delete(thumbnailMemory.keys().next().value as string);
          if (live) setVersion((value) => value + 1);
        } catch (error: unknown) {
          console.warn("[office-home] thumbnail unavailable", error instanceof Error ? error.name : "UnknownError");
        } finally {
          thumbnailsInFlight.delete(key);
        }
      }
    };
    void Promise.all(Array.from({ length: THUMBNAIL_CONCURRENCY }, worker));
    return () => { live = false; };
  }, [officeHome, missing]);
  const result: Record<string, OfficeHomeThumbnail | null> = {};
  for (const item of items) result[item.id] = thumbnailMemory.get(thumbnailKey(item)) ?? null;
  return result;
}
