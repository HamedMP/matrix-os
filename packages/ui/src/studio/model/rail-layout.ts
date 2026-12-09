import { isLockedRailItem, normalizeStudioRailLists, type StudioRailLists } from "@matrix-os/contracts/studio";

/** The part of a registered rail item the layout needs. */
export interface RailLayoutItem {
  id: string;
  /** Offered in the picker under "Not pinned" until the owner pins it (Files, Browser, Mail…). */
  defaultHidden?: boolean;
}

export interface RailLayout<T extends RailLayoutItem> {
  /** Top of the rail: Studio, the owner's pinned items, then More. */
  rail: T[];
  /** Bottom of the rail. */
  settings: T | undefined;
  /** Pinned items the owner may reorder or unpin, in rail order. */
  movable: T[];
  /** Items the owner can pin, in registry order. */
  unpinned: T[];
}

/**
 * One derivation for both hosts (spec 2781 R7, D66). `items` are the registered items whose flag
 * is on, in registry order. The owner's order comes first; pinned items the owner never placed
 * follow in registry order. Studio, More and Settings never move.
 */
export function railLayout<T extends RailLayoutItem>(items: readonly T[], prefs: { order: readonly string[]; hidden: readonly string[] }): RailLayout<T> {
  const { order, hidden } = normalizeStudioRailLists(prefs);
  const hiddenSet = new Set(hidden);
  const ordered = new Set(order);
  const byId = new Map(items.map((item) => [item.id, item] as const));
  const candidates = items.filter((item) => !isLockedRailItem(item.id));
  const isPinned = (item: T) => !hiddenSet.has(item.id) && (ordered.has(item.id) || !item.defaultHidden);

  const placed = order.flatMap((id) => {
    const item = byId.get(id);
    return item && !isLockedRailItem(id) ? [item] : [];
  });
  const movable = [...placed, ...candidates.filter((item) => !ordered.has(item.id) && isPinned(item))];
  const unpinned = candidates.filter((item) => !isPinned(item));
  const studio = byId.get("studio");
  const more = byId.get("more");
  return {
    rail: [...(studio ? [studio] : []), ...movable, ...(more ? [more] : [])],
    settings: byId.get("settings"),
    movable,
    unpinned,
  };
}

function lists(movable: readonly RailLayoutItem[], unpinned: readonly RailLayoutItem[]): StudioRailLists {
  return normalizeStudioRailLists({ order: movable.map((item) => item.id), hidden: unpinned.map((item) => item.id) });
}

/**
 * Pin or unpin one item; the result is the same when applied twice. Unpinning only adds to `hidden`.
 * Pinning an item the owner placed, or a default-visible one, only removes it from `hidden`; a
 * default-hidden item is appended after the current pinned items. `null` for a locked or unknown item.
 */
export function setRailItemPinned(items: readonly RailLayoutItem[], prefs: { order: readonly string[]; hidden: readonly string[] }, id: string, pinned: boolean): StudioRailLists | null {
  if (isLockedRailItem(id)) return null;
  const item = items.find((entry) => entry.id === id);
  if (!item) return null;
  const current = normalizeStudioRailLists(prefs);
  const hidden = current.hidden.filter((entry) => entry !== id);
  if (!pinned) return normalizeStudioRailLists({ order: current.order.filter((entry) => entry !== id), hidden: [...hidden, id] });
  if (current.order.includes(id) || !item.defaultHidden) return normalizeStudioRailLists({ order: current.order, hidden });
  const movable = railLayout(items, prefs).movable.filter((entry) => entry.id !== id);
  return normalizeStudioRailLists({ order: [...movable.map((entry) => entry.id), id], hidden });
}

/** Move a pinned item to `toIndex` among the pinned items (clamped). `null` for a locked or unpinned item. */
export function moveRailItem(items: readonly RailLayoutItem[], prefs: { order: readonly string[]; hidden: readonly string[] }, id: string, toIndex: number): StudioRailLists | null {
  const layout = railLayout(items, prefs);
  const from = layout.movable.findIndex((entry) => entry.id === id);
  if (from < 0) return null;
  const movable = [...layout.movable];
  const [item] = movable.splice(from, 1);
  const to = Math.max(0, Math.min(movable.length, Math.trunc(toIndex)));
  movable.splice(to, 0, item!);
  return lists(movable, layout.unpinned);
}

export function resetRail(): StudioRailLists {
  return { order: [], hidden: [] };
}
