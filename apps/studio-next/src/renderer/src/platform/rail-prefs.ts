import { create } from "zustand";
import type { RailItem } from "./build-registry";
import { readPersisted, writePersisted } from "./persist";

/**
 * Customize the rail (Figma 91 `3453:239320`): which destinations are pinned, in what order.
 * Studio and Settings are locked on; the More button itself is never listed.
 * Saved per window profile until the owner's rail settings have a backend (gap logged).
 */
export interface RailPrefs { order: string[]; pinned: Record<string, boolean> }

const KEY = "rail.v1";
const ID = /^[a-z0-9-]{1,40}$/;
export const LOCKED = new Set(["studio", "settings"]);
export const MORE_ID = "more";

export function restoreRailPrefs(value: unknown): RailPrefs {
  const empty: RailPrefs = { order: [], pinned: {} };
  if (!value || typeof value !== "object") return empty;
  const saved = value as Record<string, unknown>;
  const order = Array.isArray(saved.order) ? saved.order.filter((id): id is string => typeof id === "string" && ID.test(id)).slice(0, 64) : [];
  const pinned: Record<string, boolean> = {};
  if (saved.pinned && typeof saved.pinned === "object") {
    for (const [id, on] of Object.entries(saved.pinned as Record<string, unknown>).slice(0, 64)) if (ID.test(id) && typeof on === "boolean") pinned[id] = on;
  }
  return { order: [...new Set(order)], pinned };
}

export const isPinned = (item: RailItem, prefs: RailPrefs): boolean =>
  LOCKED.has(item.featureId) || item.featureId === MORE_ID || (prefs.pinned[item.featureId] ?? item.pinnedByDefault !== false);

/** Top items in the user's order: saved order first, then registry order for anything new. */
export function orderedTop(items: readonly RailItem[], prefs: RailPrefs): RailItem[] {
  const top = items.filter((item) => item.position === "top" && item.featureId !== MORE_ID);
  const rank = (item: RailItem) => {
    if (item.featureId === "studio") return -1;
    const at = prefs.order.indexOf(item.featureId);
    return at === -1 ? Number.MAX_SAFE_INTEGER : at;
  };
  return [...top].sort((a, b) => rank(a) - rank(b) || a.order - b.order);
}

/** What the rail shows, top to bottom: pinned top items, then More, then the bottom items. */
export function visibleRail(items: readonly RailItem[], prefs: RailPrefs): { top: RailItem[]; more: RailItem | null; bottom: RailItem[] } {
  return {
    top: orderedTop(items, prefs).filter((item) => isPinned(item, prefs)),
    more: items.find((item) => item.featureId === MORE_ID) ?? null,
    bottom: items.filter((item) => item.position === "bottom"),
  };
}

interface RailPrefsState extends RailPrefs {
  setPinned(featureId: string, pinned: boolean): void;
  move(featureId: string, beforeId: string | null, items: readonly RailItem[]): void;
  reset(): void;
}

const save = (prefs: RailPrefs) => writePersisted(KEY, prefs);

export const useRailPrefs = create<RailPrefsState>((set, get) => ({
  ...restoreRailPrefs(readPersisted(KEY)),
  setPinned(featureId, pinned) {
    if (LOCKED.has(featureId) || !ID.test(featureId)) return;
    const next = { order: get().order, pinned: { ...get().pinned, [featureId]: pinned } };
    set(next);
    save(next);
  },
  move(featureId, beforeId, items) {
    if (featureId === "studio" || featureId === beforeId) return;
    const ids = orderedTop(items, get()).map((item) => item.featureId).filter((id) => id !== featureId);
    const at = beforeId === null ? ids.length : Math.max(1, ids.indexOf(beforeId));
    ids.splice(at === -1 ? ids.length : at, 0, featureId);
    const next = { order: ids, pinned: get().pinned };
    set(next);
    save(next);
  },
  reset() {
    const next = { order: [], pinned: {} };
    set(next);
    save(next);
  },
}));
