import type { OfficeHomeCounts, OfficeHomeItem, OfficeHomeListReply } from "../../matrix-os";

export type HomeListView = "recent" | "pinned";
export const HOME_PAGE_SIZE = 24;
/** The gateway keeps 500 rows per app (`OFFICE_HOME_MAX_ROWS`). Its byte limit can return fewer rows than asked. */
export const HOME_ROW_CAP = 500;

/** The cursor to follow next: none once the server ends, repeats a cursor already read, or the row cap is reached. */
export function nextHomeCursor(seen: ReadonlySet<string>, next: string | null, rows: number): string | null {
  return next && !seen.has(next) && rows < HOME_ROW_CAP ? next : null;
}
type HomeSnapshot = {
  items: OfficeHomeItem[];
  pinned: OfficeHomeItem[];
  counts: OfficeHomeCounts;
  asOf: string;
  cursors: Record<HomeListView, string | null>;
  pages: Record<HomeListView, number>;
  generation: number;
  /** The gateway's pinned-set version the loaded pages share; a page with another one calls for a fresh read. */
  pinsVersion?: string | undefined;
};
type Mutation = { kind: "pin" | "remove" | "restore"; item: OfficeHomeItem };
type HomeMemory = { snapshot?: HomeSnapshot; removed: Map<string, number>; generation: number };

// Two apps currently use Home. Keep a little headroom and evict the oldest app entry on overflow.
const memory = new Map<string, HomeMemory>();
const MEMORY_MAX = 4;
const MUTATION_MAX = 64;
const listeners: Array<{ key: string; notify: () => void }> = [];

export function subscribeHome(key: string, notify: () => void): () => void {
  const listener = { key, notify };
  if (listeners.length < 32) listeners.push(listener);
  return () => { const index = listeners.indexOf(listener); if (index >= 0) listeners.splice(index, 1); };
}

function publish(key: string, entry: HomeMemory, snapshot: HomeSnapshot): void {
  entry.snapshot = snapshot;
  for (const listener of listeners) if (listener.key === key) listener.notify();
}

export function readHomeMemory(key: string): HomeMemory | undefined {
  return memory.get(key);
}

export function homeGeneration(key: string): number {
  return memory.get(key)?.generation ?? 0;
}

function writeHomeMemory(key: string): HomeMemory {
  const entry = memory.get(key) ?? { removed: new Map<string, number>(), generation: 0 };
  memory.delete(key);
  memory.set(key, entry);
  while (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value!);
  return entry;
}

export function rememberRemoval(revisions: Map<string, number>, id: string, revision: number): void {
  if ((revisions.get(id) ?? -1) > revision) return;
  revisions.delete(id);
  revisions.set(id, revision);
  while (revisions.size > MUTATION_MAX) revisions.delete(revisions.keys().next().value!);
}

export function stillRemoved(revisions: ReadonlyMap<string, number> | undefined, item: OfficeHomeItem): boolean {
  return item.revision <= (revisions?.get(item.id) ?? -1);
}

export function mergeById(a: readonly OfficeHomeItem[], b: readonly OfficeHomeItem[]): OfficeHomeItem[] {
  const byId = new Map(b.map((item) => [item.id, item]));
  for (const item of a) {
    const previous = byId.get(item.id);
    if (!previous || previous.revision <= item.revision) byId.set(item.id, item);
  }
  return [...byId.values()];
}

export function cacheHomeLists(key: string, recent: OfficeHomeListReply, pinned: OfficeHomeListReply, generation: number, pages: HomeSnapshot["pages"]): "applied" | "superseded" | "inconsistent" {
  const entry = writeHomeMemory(key);
  if (entry.generation !== generation) return "superseded";
  const currentPages = entry.snapshot?.pages;
  if (currentPages && (currentPages.recent > pages.recent || currentPages.pinned > pages.pinned)) return "superseded";
  const keep = (item: OfficeHomeItem) => !stillRemoved(entry.removed, item);
  // The two views straddled a pin change: read the pair again.
  if (recent.pinsVersion !== pinned.pinsVersion) return "inconsistent";
  // The Pinned reply supplies both membership and count. If a separate read saw a newer
  // unpin, retry the pair before publishing a count for rows that no longer belong there.
  const recentById = new Map(recent.items.map((row) => [row.id, row]));
  if (pinned.items.some((pin) => {
    const row = recentById.get(pin.id);
    return !keep(pin) || (row && row.revision > pin.revision && row.pinnedAt !== pin.pinnedAt);
  })) return "inconsistent";
  if (pinned.counts.pinned !== null && (pinned.items.length > pinned.counts.pinned
    || (pinned.nextCursor === null && pinned.items.length !== pinned.counts.pinned))) return "inconsistent";
  const pinnedById = new Map(pinned.items.map((item) => [item.id, item]));
  if (pinned.nextCursor === null && recent.items.some((item) => item.pinnedAt !== null && keep(item) && !pinnedById.has(item.id))) {
    return "inconsistent";
  }
  const items = recent.items.filter(keep).map((item) => {
    const pin = pinnedById.get(item.id);
    return pin && pin.revision > item.revision ? pin : item;
  });
  publish(key, entry, { items, pinned: pinned.items, counts: pinned.counts, asOf: recent.asOf,
    cursors: { recent: recent.nextCursor, pinned: pinned.nextCursor }, pages, generation, pinsVersion: pinned.pinsVersion });
  return "applied";
}

/**
 * Expanding reads a single page. The page is checked against the other view with the same rules as a
 * full refresh: a newer revision of a row wins in both lists at once, and any disagreement (or a changed
 * pin count) calls for a fresh read of all the loaded pages.
 */
export function cacheHomePage(key: string, view: HomeListView, cursor: string, reply: OfficeHomeListReply, generation: number): boolean {
  const entry = memory.get(key);
  const snapshot = entry?.snapshot;
  if (!entry || !snapshot || entry.generation !== generation || snapshot.cursors[view] !== cursor) return true;
  const rows = reply.items.filter((item) => !stillRemoved(entry.removed, item));
  const pages = { ...snapshot.pages, [view]: Math.min(HOME_ROW_CAP, snapshot.pages[view] + 1) };
  let items = view === "recent" ? mergeById(rows, snapshot.items) : snapshot.items;
  let pinned = view === "pinned" ? mergeById(rows, snapshot.pinned) : snapshot.pinned;
  const nextCursor = nextHomeCursor(new Set([cursor]), reply.nextCursor, (view === "recent" ? items : pinned).length);
  let disagrees = false;
  const pinnedComplete = (view === "pinned" ? nextCursor : snapshot.cursors.pinned) === null;
  for (const row of rows) {
    const other = (view === "recent" ? snapshot.pinned : snapshot.items).find((item) => item.id === row.id);
    if (!other) {
      if (view === "recent" && row.pinnedAt !== null && pinnedComplete) disagrees = true;
      continue;
    }
    if (other.revision === row.revision) continue;
    if (other.pinnedAt !== row.pinnedAt) disagrees = true;
    const newer = other.revision > row.revision ? other : row;
    items = replaceHomeRow(items, newer, false);
    pinned = replacePinnedRow(pinned, newer);
  }
  // The pin set moved since the loaded pages were read (a swap keeps the count): read them again.
  const changed = disagrees || reply.pinsVersion !== snapshot.pinsVersion || reply.counts.pinned !== snapshot.counts.pinned
    || (view === "pinned" && reply.counts.pinned !== null && nextCursor === null && pinned.length !== reply.counts.pinned);
  publish(key, entry, { ...snapshot, items, pinned, pages, cursors: { ...snapshot.cursors, [view]: nextCursor },
    counts: changed ? { ...snapshot.counts, pinned: null } : snapshot.counts });
  return !changed;
}

function replaceHomeRow(rows: OfficeHomeItem[], item: OfficeHomeItem, insert: boolean): OfficeHomeItem[] {
  if (rows.some((row) => row.id === item.id)) {
    return rows.map((row) => row.id === item.id && row.revision <= item.revision ? item : row);
  }
  if (!insert) return rows;
  return [...rows, item].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt) || b.id.localeCompare(a.id));
}

function replacePinnedRow(rows: OfficeHomeItem[], item: OfficeHomeItem): OfficeHomeItem[] {
  if (rows.some((row) => row.id === item.id && row.revision > item.revision)) return rows;
  const others = rows.filter((row) => row.id !== item.id);
  if (item.pinnedAt === null) return others;
  return [...others, item].sort((a, b) => (b.pinnedAt ?? "").localeCompare(a.pinnedAt ?? "") || b.id.localeCompare(a.id));
}

export function commitHomeMutation(key: string, mutation: Mutation): void {
  const entry = writeHomeMemory(key);
  const { item, kind } = mutation;
  if (stillRemoved(entry.removed, item)) return;
  if (kind === "remove") rememberRemoval(entry.removed, item.id, item.revision);
  entry.generation++;
  const previous = entry.snapshot;
  if (!previous) return;
  const latest = mergeById(previous.items, previous.pinned).find((row) => row.id === item.id);
  if (latest && latest.revision > item.revision) {
    publish(key, entry, { ...previous, generation: entry.generation });
    return;
  }
  const keep = (row: OfficeHomeItem) => row.id !== item.id;
  publish(key, entry, {
    ...previous,
    items: kind === "remove" ? previous.items.filter(keep) : replaceHomeRow(previous.items, item, kind === "restore"),
    pinned: kind === "remove" ? previous.pinned.filter(keep) : replacePinnedRow(previous.pinned, item),
    counts: { ...previous.counts, pinned: null },
    generation: entry.generation,
  });
}

export function clearHomeMemory(): void {
  memory.clear();
}
