/**
 * The app side of the office home (spec 2788 HOME-1, HOME-2): whether the new
 * home is on, and the Recent/Pinned state with optimistic, revision-checked
 * pins. Apps reach the gateway only through `MatrixOS.officeHome`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MatrixOSOfficeHome, OfficeHomeCounts, OfficeHomeItem } from "../../matrix-os";
import { withPendingPins, type PendingPin } from "./home-model";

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
  if (!bridge?.officeHome) return false;
  if (bridge.features && "office_v2" in bridge.features) return bridge.features.office_v2 ?? null;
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
  useEffect(() => {
    if (read !== "probe" || !bridge?.officeHome) return undefined;
    let live = true;
    bridge.officeHome.list({ view: "recent", limit: 1 }).then(
      () => { if (live) setProbed(true); },
      (error: unknown) => {
        if (!isUnavailable(error)) console.warn("[office-home] probe failed", error instanceof Error ? error.name : "UnknownError");
        if (live) setProbed(false);
      },
    );
    return () => { live = false; };
  }, [bridge, read]);
  return read === "probe" ? probed : read;
}

export interface OfficeHomeState {
  status: "loading" | "ready" | "error";
  items: OfficeHomeItem[];
  pinned: OfficeHomeItem[];
  counts: OfficeHomeCounts | null;
  asOf: string | null;
  /** Ids whose pin conflicted with a change made elsewhere: the owner's choice stays visible until resolved. */
  conflicts: string[];
  reload: () => void;
  togglePin: (item: OfficeHomeItem) => void;
  /** Keep the owner's choice after a conflict: re-apply it on the server's current revision. */
  keepMine: (id: string) => void;
  /** Drop the owner's choice after a conflict and show the server's state. */
  useTheirs: (id: string) => void;
  remove: (item: OfficeHomeItem) => Promise<void>;
}

/** The home cache kept in memory per app, so a reopened home paints in one frame and then reconciles (spec §4). */
const memory = new Map<string, { items: OfficeHomeItem[]; pinned: OfficeHomeItem[]; counts: OfficeHomeCounts; asOf: string }>();
const MEMORY_MAX = 4;

export function useOfficeHome(officeHome: MatrixOSOfficeHome | undefined, cacheKey: string, now: () => Date = () => new Date()): OfficeHomeState {
  const cached = memory.get(cacheKey);
  const [status, setStatus] = useState<OfficeHomeState["status"]>(cached ? "ready" : "loading");
  const [items, setItems] = useState<OfficeHomeItem[]>(cached?.items ?? []);
  const [pinnedServer, setPinnedServer] = useState<OfficeHomeItem[]>(cached?.pinned ?? []);
  const [counts, setCounts] = useState<OfficeHomeCounts | null>(cached?.counts ?? null);
  const [asOf, setAsOf] = useState<string | null>(cached?.asOf ?? null);
  const [pending, setPending] = useState<PendingPin[]>([]);
  const [generation, setGeneration] = useState(0);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  useEffect(() => {
    if (!officeHome) { setStatus("error"); return; }
    let current = true;
    Promise.all([officeHome.list({ view: "recent", limit: 24 }), officeHome.list({ view: "pinned", limit: 24 })]).then(
      ([recent, pinned]) => {
        if (!current) return;
        setItems(recent.items); setPinnedServer(pinned.items); setCounts(recent.counts); setAsOf(recent.asOf); setStatus("ready");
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

  const sendPin = useCallback((item: OfficeHomeItem, pinned: boolean) => {
    if (!officeHome) return;
    setPending((list) => [...list.filter((entry) => entry.id !== item.id), { id: item.id, pinned, conflict: false }]);
    officeHome.pin({ id: item.id, pinned, baseRevision: item.revision }).then(
      ({ item: saved }) => {
        if (!live.current) return;
        setItems((list) => list.map((entry) => (entry.id === saved.id ? saved : entry)));
        setPinnedServer((list) => (saved.pinnedAt ? [saved, ...list.filter((entry) => entry.id !== saved.id)] : list.filter((entry) => entry.id !== saved.id)));
        setCounts((value) => (value && value.pinned !== null ? { ...value, pinned: Math.max(0, value.pinned + (pinned ? 1 : -1)) } : value));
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
      },
    );
  }, [officeHome]);

  const all = useMemo(() => mergeById(items, pinnedServer), [items, pinnedServer]);
  const togglePin = useCallback((item: OfficeHomeItem) => sendPin(item, item.pinnedAt === null), [sendPin]);

  const keepMine = useCallback((id: string) => {
    const choice = pending.find((entry) => entry.id === id);
    if (!choice || !officeHome) return;
    // Read the server's current revision, then re-apply the owner's choice on it.
    officeHome.list({ view: "recent", limit: 50 }).then((reply) => {
      const fresh = reply.items.find((entry) => entry.id === id);
      if (fresh) sendPin(fresh, choice.pinned);
      else setPending((list) => list.filter((entry) => entry.id !== id));
    }, (error: unknown) => console.warn("[office-home] reread failed", error instanceof Error ? error.name : "UnknownError"));
  }, [pending, officeHome, sendPin]);

  const useTheirs = useCallback((id: string) => {
    setPending((list) => list.filter((entry) => entry.id !== id));
    reload();
  }, [reload]);

  const remove = useCallback(async (item: OfficeHomeItem) => {
    if (!officeHome) return;
    await officeHome.remove({ id: item.id, baseRevision: item.revision });
    if (!live.current) return;
    setItems((list) => list.filter((entry) => entry.id !== item.id));
    setPinnedServer((list) => list.filter((entry) => entry.id !== item.id));
  }, [officeHome]);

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
    status, items: visible, pinned, counts: shownCounts, asOf,
    conflicts: pending.filter((entry) => entry.conflict).map((entry) => entry.id),
    reload, togglePin, keepMine, useTheirs, remove,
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
}
