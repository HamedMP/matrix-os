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
  // Consecutive `unavailable` answers after the home was confirmed on: one could be a transient
  // bridge failure (same error code), so it switches off only after a second, a moment later.
  const strikes = useRef(0);
  useEffect(() => {
    if ((read !== "probe" && read !== true) || !bridge?.officeHome) return undefined;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    bridge.officeHome.enabled().then(
      () => { strikes.current = 0; if (live) setProbed(true); },
      (error: unknown) => {
        if (!isUnavailable(error)) console.warn("[office-home] probe failed", error instanceof Error ? error.name : "UnknownError");
        if (!live) return;
        // A home already confirmed (snapshot or an earlier probe) is not switched off by a network
        // hiccup, and only by a second `unavailable` a moment later; a cold start stays fail-closed.
        const confirmed = read === true || probedRef.current === true;
        if (confirmed && !isUnavailable(error)) { setProbed(true); return; }
        if (confirmed && probedRef.current === true && strikes.current === 0) {
          strikes.current = 1;
          retry = setTimeout(() => setRecheck((value) => value + 1), FLAG_RECHECK_RETRY_MS);
          return;
        }
        strikes.current = 0;
        setProbed(false);
      },
    );
    return () => { live = false; clearTimeout(retry); };
  }, [bridge, read, recheck]);
  const probedRef = useRef(probed);
  useEffect(() => { probedRef.current = probed; }, [probed]);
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
/** A confirmed home rechecks this long after one `unavailable` answer before switching off. */
export const FLAG_RECHECK_RETRY_MS = 2_000;
/** Removals offered for Undo at once; older ones past this simply stay removed. */
export const UNDO_MAX = 5;
/** Removed ids remembered per view to drop stale list replies (oldest forgotten first). */
const REMOVING_MAX = 64;

/** Remembers a removal with the row's revision: a reply holding a newer revision (reopened elsewhere) is live again. */
function rememberRemoving(map: Map<string, number>, id: string, revision: number): void {
  map.delete(id);
  map.set(id, revision);
  while (map.size > REMOVING_MAX) map.delete(map.keys().next().value as string);
}

/** False for a row removed here at this revision or older; a newer revision is a reopened file. */
function stillRemoved(map: Map<string, number>, item: OfficeHomeItem): boolean {
  const removedAt = map.get(item.id);
  return removedAt !== undefined && item.revision <= removedAt;
}

/** The reply's rows, except where this view already holds a newer revision of the same row. */
function preferNewer(reply: OfficeHomeItem[], local: readonly OfficeHomeItem[]): OfficeHomeItem[] {
  const byId = new Map(local.map((item) => [item.id, item]));
  return reply.map((item) => {
    const mine = byId.get(item.id);
    return mine && mine.revision > item.revision ? mine : item;
  });
}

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
  // Ids removed in this view: a list reply read before the removal must not bring them back.
  const removing = useRef(new Map<string, number>());
  // Bumped by every list load: a next-page reply from an older load is dropped.
  const listGeneration = useRef(0);

  useEffect(() => {
    if (!officeHome) { setStatus("error"); return; }
    let current = true;
    const generationAtStart = ++listGeneration.current;
    Promise.all([officeHome.list({ view: "recent", limit: 24 }), officeHome.list({ view: "pinned", limit: 24 })]).then(
      ([recent, pinned]) => {
        if (!current || generationAtStart !== listGeneration.current) return;
        const keep = (item: OfficeHomeItem) => !stillRemoved(removing.current, item);
        const recentItems = recent.items.filter(keep);
        const pinnedItems = pinned.items.filter(keep);
        // Rows changed here since the read started (a confirmed pin) keep their newer revision.
        setItems((local) => preferNewer(recentItems, local));
        setPinnedServer((local) => preferNewer(pinnedItems, local));
        setCounts(recent.counts); setAsOf(recent.asOf); setStatus("ready");
        setCursors({ recent: recent.nextCursor, pinned: pinned.nextCursor });
        // The warm cache holds the reconciled rows, so a remount never shows a removed card.
        memory.delete(cacheKey);
        memory.set(cacheKey, { items: recentItems, pinned: pinnedItems, counts: recent.counts, asOf: recent.asOf });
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
    const generationAtStart = listGeneration.current;
    officeHome.list({ view, limit: 24, cursor }).then(
      (raw) => {
        if (!live.current || generationAtStart !== listGeneration.current) return;
        const reply = { ...raw, items: raw.items.filter((item) => !stillRemoved(removing.current, item)) };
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
        // Any other failure (offline, busy bridge) is said too: the choice never just disappears.
        setRemoveError(code === "limit" ? `You can pin up to ${OFFICE_HOME_MAX_PINNED} files. Unpin one first.` : `Couldn't pin ${item.name} · Try again`);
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
  // Unique across rows and time: a cleared entry never lets an old lookup's token match again.
  const resolutionSeq = useRef(0);
  const nextResolution = (id: string): number => {
    const token = ++resolutionSeq.current;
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
    }, (error: unknown) => {
      console.warn("[office-home] reread failed", error instanceof Error ? error.name : "UnknownError");
      // Clear this lookup so a retry starts from the current revision, and say it failed.
      if (resolutions.current.get(id) === token) resolutions.current.delete(id);
      if (live.current) setRemoveError("Couldn't check the latest pin · Try keep mine again");
    });
  }, [pending, officeHome, sendPin, reload]);

  const useTheirs = useCallback((id: string) => {
    // Cancels a keep mine still in flight for this row.
    nextResolution(id);
    resolutions.current.delete(id);
    setPending((list) => list.filter((entry) => entry.id !== id));
    reload();
  }, [reload]);

  // Removals still undoable, each with its own deadline (newest last, at most UNDO_MAX).
  const [removals, setRemovals] = useState<Array<{ item: OfficeHomeItem; revision: number; seq: number; until: number }>>([]);
  const removalSeq = useRef(0);
  const remove = useCallback((item: OfficeHomeItem) => {
    if (!officeHome) return;
    const seq = ++removalSeq.current;
    // A list reply that started before this click must not bring the card back.
    rememberRemoving(removing.current, item.id, item.revision);
    // Optimistic: the card goes at once; a failure puts it back and says so.
    setItems((list) => list.filter((entry) => entry.id !== item.id));
    setPinnedServer((list) => list.filter((entry) => entry.id !== item.id));
    officeHome.remove({ id: item.id, baseRevision: item.revision }).then(
      ({ revision }) => {
        if (!live.current) return;
        // Ordered by click, not by reply, so a slow older reply never takes the newer one's place.
        // The removal's own revision: only a newer one (reopened elsewhere) shows the card again.
        rememberRemoving(removing.current, item.id, revision);
        setRemovals((list) => [...list, { item, revision, seq, until: Date.now() + UNDO_WINDOW_MS }].sort((x, y) => x.seq - y.seq).slice(-UNDO_MAX));
        // The server stops counting a removed row as pinned; Undo reloads the count.
        if (item.pinnedAt !== null) setCounts((value) => (value && value.pinned !== null ? { ...value, pinned: Math.max(0, value.pinned - 1) } : value));
      },
      (error: unknown) => {
        console.warn("[office-home] remove failed", error instanceof Error ? error.name : "UnknownError");
        removing.current.delete(item.id);
        if (!live.current) return;
        setRemoveError("Couldn't remove · Your list was refreshed");
        reload();
      },
    );
  }, [officeHome, reload]);
  // Each Undo ends at its own deadline; the next one to end sets the timer.
  useEffect(() => {
    if (removals.length === 0) return undefined;
    const next = Math.min(...removals.map((entry) => entry.until));
    const timer = setTimeout(() => setRemovals((list) => list.filter((entry) => entry.until > Date.now())), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [removals]);
  const removed = removals.at(-1) ?? null;
  // Undo takes back the newest removal; older ones keep their own Undo.
  const undoRemove = useCallback(() => {
    if (!removed || !officeHome) return;
    const { item, revision, seq } = removed;
    setRemovals((list) => list.filter((entry) => entry.seq !== seq));
    officeHome.restore({ id: item.id, baseRevision: revision }).then(
      () => { removing.current.delete(item.id); if (live.current) reload(); },
      (error: unknown) => {
        console.warn("[office-home] undo failed", error instanceof Error ? error.name : "UnknownError");
        const conflict = (error as { code?: string } | null)?.code === "conflict";
        if (live.current) { setRemoveError(conflict ? "Couldn't undo · Changed elsewhere" : "Couldn't undo · Try again"); reload(); }
      },
    );
  }, [removed, officeHome, reload]);
  const dismissRemoved = useCallback(() => { setRemovals([]); setRemoveError(null); }, []);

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
