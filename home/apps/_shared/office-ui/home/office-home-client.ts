/**
 * The app side of the office home (spec 2788 HOME-1, HOME-2): whether the new
 * home is on, and the Recent/Pinned state with optimistic, revision-checked
 * pins. Apps reach the gateway only through `MatrixOS.officeHome`.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MatrixOSOfficeHome, OfficeHomeCounts, OfficeHomeItem, OfficeHomeListReply } from "../../matrix-os";
import { withPendingPins, type PendingPin } from "./home-model";
import { HOME_PAGE_SIZE, HOME_ROW_CAP, cacheHomeLists, cacheHomePage, clearHomeMemory, commitHomeMutation, homeGeneration, mergeById, nextHomeCursor, readHomeMemory, rememberRemoval, stillRemoved, subscribeHome, type HomeListView } from "./office-home-memory";
import { clearHomeThumbnails } from "./office-home-thumbnails";

export { useThumbnails } from "./office-home-thumbnails";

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
  // or server-side flag answers `{ enabled: false }`, and the app goes back to its shipped screens.
  // A rejected probe is a failure to ask, not "off": a home already confirmed (snapshot or an earlier
  // probe) stays on, so its cached lists show their stale state; a cold start stays fail-closed.
  useEffect(() => {
    if ((read !== "probe" && read !== true) || !bridge?.officeHome) return undefined;
    let live = true;
    bridge.officeHome.enabled().then(
      (reply) => { if (live) setProbed(reply?.enabled === true); },
      (error: unknown) => {
        if (!isUnavailable(error)) console.warn("[office-home] probe failed", error instanceof Error ? error.name : "UnknownError");
        if (!live) return;
        if (read !== true && probedRef.current !== true) setProbed(false);
      },
    );
    return () => { live = false; };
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
  status: "loading" | "ready" | "stale" | "error";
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
  /** The view whose last Show more failed; its rows stay and the button retries that page. */
  moreFailed: "recent" | "pinned" | null;
  /** Ids with a pin request in flight; their pin button waits. */
  pinPending: string[];
  pinFailures: readonly PinFailure[];
  retryPin: (id: string) => void;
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
/** Removals offered for Undo at once; older ones past this simply stay removed. */
export const UNDO_MAX = 5;
const PIN_RECOVERY_MAX = 64;
type PinFailure = { id: string; message: string } & ({ kind: "write"; pinned: boolean } | { kind: "lookup" });

/** The row's current server state from Pinned, then Recent, or null when it is not on the home. */
async function findCurrentRow(officeHome: MatrixOSOfficeHome, id: string): Promise<OfficeHomeItem | null> {
  for (const view of ["pinned", "recent"] as const) {
    let cursor: string | null = null;
    const seen = new Set<string>();
    let rows = 0;
    do {
      const reply: OfficeHomeListReply = await officeHome.list({ view, limit: 50, ...(cursor ? { cursor } : {}) });
      const found = reply.items.find((entry) => entry.id === id);
      if (found) return found;
      if (cursor) seen.add(cursor);
      rows += reply.items.length;
      cursor = nextHomeCursor(seen, reply.nextCursor, rows);
    } while (cursor && seen.size < HOME_ROW_CAP);
  }
  return null;
}

/** Use fresh cursors, and stop if a new request replaces this one during pagination. */
async function readHomePages(officeHome: MatrixOSOfficeHome, view: HomeListView, pages: number, active: () => boolean): Promise<OfficeHomeListReply | null> {
  const first = await officeHome.list({ view, limit: HOME_PAGE_SIZE });
  const seen = new Set<string>();
  let reply = { ...first, nextCursor: nextHomeCursor(seen, first.nextCursor, first.items.length) };
  for (let page = 1; page < pages && reply.nextCursor && active(); page++) {
    const cursor: string = reply.nextCursor;
    seen.add(cursor);
    const next = await officeHome.list({ view, limit: HOME_PAGE_SIZE, cursor });
    if (next.pinsVersion !== reply.pinsVersion || (view === "pinned" && next.counts.pinned !== reply.counts.pinned)) return null;
    const items = mergeById(next.items, reply.items);
    reply = { ...reply, items, nextCursor: nextHomeCursor(seen, next.nextCursor, items.length) };
  }
  return reply;
}

export function useOfficeHome(officeHome: MatrixOSOfficeHome | undefined, cacheKey: string, now: () => Date = () => new Date()): OfficeHomeState {
  const subscribe = useCallback((notify: () => void) => subscribeHome(cacheKey, notify), [cacheKey]);
  const snapshot = useCallback(() => readHomeMemory(cacheKey)?.snapshot, [cacheKey]);
  const cached = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState<PendingPin[]>([]);
  const [pinFailures, setPinFailures] = useState<PinFailure[]>([]);
  /** Why the last remove or undo failed, shown in the undo bar. */
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [moreFailed, setMoreFailed] = useState<"recent" | "pinned" | null>(null);
  const [generation, setGeneration] = useState(0);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // This view hides in-flight removals optimistically. Confirmed revisions live in the app cache.
  const removing = useRef(new Map<string, number>());
  // Bumped by every list load: a next-page reply from an older load is dropped.
  const listGeneration = useRef(0);
  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  const mutation = cached?.generation ?? 0;

  useEffect(() => {
    if (!officeHome) return;
    let current = true;
    const generationAtStart = ++listGeneration.current;
    const mutationGeneration = homeGeneration(cacheKey);
    const pages = readHomeMemory(cacheKey)?.snapshot?.pages ?? { recent: 1, pinned: 1 };
    const active = () => current && generationAtStart === listGeneration.current;
    const bridge = officeHome;
    async function refresh() {
      try {
        // The views can straddle another window's write. Retry once with fresh cursors.
        for (let attempt = 0; attempt < 2; attempt++) {
          const [recent, pinned] = await Promise.all([
            readHomePages(bridge, "recent", pages.recent, active), readHomePages(bridge, "pinned", pages.pinned, active),
          ]);
          if (!active()) return;
          if (!recent || !pinned) continue;
          const result = cacheHomeLists(cacheKey, recent, pinned, mutationGeneration, pages);
          if (result === "applied") { setLoadFailed(false); return; }
          if (result === "superseded") return;
        }
        setLoadFailed(true);
      } catch (error: unknown) {
        console.warn("[office-home] list failed", error instanceof Error ? error.name : "UnknownError");
        if (active()) setLoadFailed(true);
      }
    }
    void refresh();
    return () => { current = false; };
  }, [officeHome, cacheKey, generation, mutation]);

  // The cursor each view's Show more is reading: a repeated click waits for that answer.
  const moreInFlight = useRef<Partial<Record<HomeListView, string>>>({});
  /** Appends the next page of Recent or Pinned. */
  const loadMore = useCallback((view: "recent" | "pinned") => {
    const cursor = cached?.cursors[view];
    if (!officeHome || !cursor || moreInFlight.current[view] === cursor) return;
    moreInFlight.current[view] = cursor;
    const generationAtStart = listGeneration.current;
    const mutationGeneration = homeGeneration(cacheKey);
    // A newer list load or another page took this request's place.
    const superseded = () => !live.current || generationAtStart !== listGeneration.current || readHomeMemory(cacheKey)?.snapshot?.cursors[view] !== cursor;
    setMoreFailed(null);
    officeHome.list({ view, limit: HOME_PAGE_SIZE, cursor }).then(
      (reply) => {
        if (moreInFlight.current[view] === cursor) delete moreInFlight.current[view];
        if (superseded()) return;
        if (!cacheHomePage(cacheKey, view, cursor, reply, mutationGeneration)) reload();
      },
      (error: unknown) => {
        if (moreInFlight.current[view] === cursor) delete moreInFlight.current[view];
        console.warn("[office-home] next page failed", error instanceof Error ? error.name : "UnknownError");
        // The loaded rows stay; the owner sees the failure and can ask for that page again.
        if (!superseded()) setMoreFailed(view);
      },
    );
  }, [officeHome, cacheKey, cached?.cursors, reload]);

  // A fresh lookup token supersedes any older response for the same row.
  const resolutions = useRef(new Map<string, number>());
  const resolutionSeq = useRef(0);
  const clearPinFailure = useCallback((id: string) => {
    setPinFailures((list) => list.filter((entry) => entry.id !== id));
  }, []);
  const showPinFailure = useCallback((failure: PinFailure) => {
    setPinFailures((list) => [...list.filter((entry) => entry.id !== failure.id), failure].slice(-PIN_RECOVERY_MAX));
  }, []);

  const sendPin = useCallback((item: OfficeHomeItem, pinned: boolean) => {
    if (!officeHome) return;
    resolutions.current.delete(item.id);
    clearPinFailure(item.id);
    setPending((list) => [...list.filter((entry) => entry.id !== item.id), { id: item.id, pinned, conflict: false }]);
    officeHome.pin({ id: item.id, pinned, baseRevision: item.revision }).then(
      ({ item: saved }) => {
        commitHomeMutation(cacheKey, { kind: "pin", item: saved });
        if (live.current) setPending((list) => list.filter((entry) => entry.id !== saved.id));
      },
      (error: unknown) => {
        if (!live.current || stillRemoved(removing.current, item) || stillRemoved(readHomeMemory(cacheKey)?.removed, item)) return;
        const code = (error as { code?: string } | null)?.code;
        if (code === "conflict") {
          setPending((list) => list.map((entry) => (entry.id === item.id ? { ...entry, conflict: true } : entry)));
          return;
        }
        console.warn("[office-home] pin failed", error instanceof Error ? error.name : "UnknownError");
        setPending((list) => list.filter((entry) => entry.id !== item.id));
        const message = code === "limit"
          ? `You can pin up to ${OFFICE_HOME_MAX_PINNED} files. Unpin one first.`
          : pinned ? "Couldn't pin this file" : "Couldn't unpin this file";
        showPinFailure({ id: item.id, kind: "write", pinned, message });
      },
    );
  }, [officeHome, cacheKey, clearPinFailure, showPinFailure]);

  const keep = (item: OfficeHomeItem) => !stillRemoved(removing.current, item);
  const items = (cached?.items ?? []).filter(keep);
  const listedPins = (cached?.pinned ?? []).filter(keep);
  const all = mergeById(items, listedPins);
  // One pin request per item at a time: a second click waits for the first answer instead of racing it.
  const togglePin = useCallback((item: OfficeHomeItem) => {
    if (pending.some((entry) => entry.id === item.id && !entry.conflict)) return;
    sendPin(item, item.pinnedAt === null);
  }, [sendPin, pending]);

  const keepMine = useCallback((id: string) => {
    const choice = pending.find((entry) => entry.id === id);
    if (!choice || !officeHome) return;
    clearPinFailure(id);
    const token = ++resolutionSeq.current;
    resolutions.current.delete(id);
    resolutions.current.set(id, token);
    while (resolutions.current.size > PIN_RECOVERY_MAX) resolutions.current.delete(resolutions.current.keys().next().value!);
    // Read the server's current revision, then re-apply the owner's choice on it. The row can
    // be on any page (reached through Show more), so read Pinned, then Recent, page by page.
    void findCurrentRow(officeHome, id).then((fresh) => {
      if (!live.current || resolutions.current.get(id) !== token) return;
      resolutions.current.delete(id);
      if (fresh) { sendPin(fresh, choice.pinned); return; }
      showPinFailure({ id, kind: "lookup", message: "Couldn't find this file on your home" });
      reload();
    }, (error: unknown) => {
      if (!live.current || resolutions.current.get(id) !== token) return;
      resolutions.current.delete(id);
      console.warn("[office-home] reread failed", error instanceof Error ? error.name : "UnknownError");
      showPinFailure({ id, kind: "lookup", message: "Couldn't check the latest pin" });
    });
  }, [pending, officeHome, sendPin, reload, clearPinFailure, showPinFailure]);

  const useTheirs = useCallback((id: string) => {
    // Cancels a keep mine still in flight for this row.
    resolutions.current.delete(id);
    clearPinFailure(id);
    setPending((list) => list.filter((entry) => entry.id !== id));
    reload();
  }, [reload, clearPinFailure]);

  const retryPin = useCallback((id: string) => {
    const failure = pinFailures.find((entry) => entry.id === id);
    if (!failure) return;
    if (failure.kind === "lookup") { keepMine(id); return; }
    const item = all.find((entry) => entry.id === id);
    if (item) sendPin(item, failure.pinned);
  }, [all, keepMine, pinFailures, sendPin]);

  // Removals still undoable, each with its own deadline (newest last, at most UNDO_MAX).
  const [removals, setRemovals] = useState<Array<{ item: OfficeHomeItem; revision: number; seq: number; until: number }>>([]);
  const removalSeq = useRef(0);
  const remove = useCallback((item: OfficeHomeItem) => {
    if (!officeHome) return;
    const seq = ++removalSeq.current;
    // A list reply that started before this click must not bring the card back.
    rememberRemoval(removing.current, item.id, item.revision);
    resolutions.current.delete(item.id);
    clearPinFailure(item.id);
    setPending((list) => list.filter((entry) => entry.id !== item.id));
    // `unavailable` may have committed after the answer. The same request under the same operation id
    // answers the committed removal (or makes it), so Undo starts from a confirmed removal.
    const request = { id: item.id, baseRevision: item.revision, opId: globalThis.crypto?.randomUUID?.() };
    officeHome.remove(request).catch((error: unknown) => {
      if ((error as { code?: unknown } | null)?.code !== "unavailable" || !request.opId) throw error;
      return officeHome.remove(request);
    }).then(
      ({ revision }) => {
        commitHomeMutation(cacheKey, { kind: "remove", item: { ...item, revision } });
        if (removing.current.get(item.id) === item.revision) removing.current.delete(item.id);
        if (!live.current) return;
        // Ordered by click, not by reply, so a slow older reply never takes the newer one's place.
        setRemovals((list) => [...list, { item, revision, seq, until: Date.now() + UNDO_WINDOW_MS }].sort((x, y) => x.seq - y.seq).slice(-UNDO_MAX));
      },
      (error: unknown) => {
        console.warn("[office-home] remove failed", error instanceof Error ? error.name : "UnknownError");
        if (removing.current.get(item.id) === item.revision) removing.current.delete(item.id);
        if (!live.current) return;
        // Still `unavailable` after asking again: a removal moves the revision exactly one on, so Undo
        // stays offered for that revision, and shows only once the refreshed list no longer has the card.
        const unconfirmed = (error as { code?: unknown } | null)?.code === "unavailable";
        if (unconfirmed) {
          setRemovals((list) => [...list, { item, revision: item.revision + 1, seq, until: Date.now() + UNDO_WINDOW_MS }].sort((x, y) => x.seq - y.seq).slice(-UNDO_MAX));
        }
        setRemoveError(unconfirmed ? "Couldn't confirm the removal · Your list was refreshed" : "Couldn't remove · Your list was refreshed");
        reload();
      },
    );
  }, [officeHome, cacheKey, reload, clearPinFailure]);
  // Each Undo ends at its own deadline; the next one to end sets the timer.
  useEffect(() => {
    if (removals.length === 0) return undefined;
    const next = Math.min(...removals.map((entry) => entry.until));
    const timer = setTimeout(() => setRemovals((list) => list.filter((entry) => entry.until > Date.now())), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [removals]);
  // A removal is undoable only while its card is gone from the list (an unconfirmed one may not have happened).
  const removed = removals.filter((entry) => !items.some((item) => item.id === entry.item.id)).at(-1) ?? null;
  // Undo takes back the newest removal; older ones keep their own Undo.
  const undoRemove = useCallback(() => {
    if (!removed || !officeHome) return;
    const { item, revision, seq } = removed;
    setRemovals((list) => list.filter((entry) => entry.seq !== seq));
    officeHome.restore({ id: item.id, baseRevision: revision }).then(
      ({ item: restored }) => commitHomeMutation(cacheKey, { kind: "restore", item: restored }),
      (error: unknown) => {
        console.warn("[office-home] undo failed", error instanceof Error ? error.name : "UnknownError");
        const conflict = (error as { code?: string } | null)?.code === "conflict";
        if (live.current) { setRemoveError(conflict ? "Couldn't undo · Changed elsewhere" : "Couldn't undo · Try again"); reload(); }
      },
    );
  }, [removed, officeHome, cacheKey, reload]);
  const dismissRemoved = useCallback(() => { setRemovals([]); setRemoveError(null); }, []);

  const at = now();
  const visible = withPendingPins(items, pending, at);
  const pinChoices = items.filter((item) => pending.some((entry) => entry.id === item.id && entry.pinned));
  const pinned = withPendingPins(mergeById(pinChoices, listedPins), pending, at).filter((item) => item.pinnedAt !== null)
    .sort((a, b) => (b.pinnedAt as string).localeCompare(a.pinnedAt as string));
  const counts = cached?.counts ?? null;
  const pendingPin = pending.length > 0 || removing.current.size > 0;
  return {
    officeHome, status: !officeHome ? "error" : loadFailed ? (cached ? "stale" : "error") : cached ? "ready" : "loading",
    items: visible, pinned, counts: counts && pendingPin ? { ...counts, pinned: null } : counts, asOf: cached?.asOf ?? null,
    conflicts: pending.filter((entry) => entry.conflict).map((entry) => entry.id),
    reload, togglePin, keepMine, useTheirs, remove,
    hasMore: { recent: !!cached?.cursors.recent, pinned: !!cached?.cursors.pinned }, loadMore, moreFailed,
    pinPending: pending.filter((entry) => !entry.conflict).map((entry) => entry.id),
    pinFailures, retryPin,
    removed: removed?.item ?? null, removeFailed: removeError, undoRemove, dismissRemoved,
  };
}

/** Test seam: forget the in-memory home cache. */
export function clearOfficeHomeMemory(): void {
  clearHomeMemory();
  clearHomeThumbnails();
}
