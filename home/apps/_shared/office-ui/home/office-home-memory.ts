import type { OfficeHomeCounts, OfficeHomeItem, OfficeHomeListReply } from "../../matrix-os";

type HomeSnapshot = { items: OfficeHomeItem[]; pinned: OfficeHomeItem[]; counts: OfficeHomeCounts; asOf: string };
type HomeMemory = { snapshot?: HomeSnapshot; removed: Map<string, number> };

// Two apps currently use Home. Keep a little headroom and evict the oldest app entry on overflow.
const memory = new Map<string, HomeMemory>();
const MEMORY_MAX = 4;
const REMOVAL_MAX = 64;

export function readHomeMemory(key: string): HomeMemory | undefined {
  return memory.get(key);
}

function writeHomeMemory(key: string): HomeMemory {
  const entry = memory.get(key) ?? { removed: new Map<string, number>() };
  memory.delete(key);
  memory.set(key, entry);
  while (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value!);
  return entry;
}

export function rememberRemoval(revisions: Map<string, number>, id: string, revision: number): void {
  if ((revisions.get(id) ?? -1) > revision) return;
  revisions.delete(id);
  revisions.set(id, revision);
  while (revisions.size > REMOVAL_MAX) revisions.delete(revisions.keys().next().value!);
}

export function stillRemoved(revisions: ReadonlyMap<string, number> | undefined, item: OfficeHomeItem): boolean {
  return item.revision <= (revisions?.get(item.id) ?? -1);
}

export function preferNewer(reply: OfficeHomeItem[], local: readonly OfficeHomeItem[]): OfficeHomeItem[] {
  const byId = new Map(local.map((item) => [item.id, item]));
  return reply.map((item) => {
    const mine = byId.get(item.id);
    return mine && mine.revision > item.revision ? mine : item;
  });
}

export function mergeById(a: readonly OfficeHomeItem[], b: readonly OfficeHomeItem[]): OfficeHomeItem[] {
  const byId = new Map(b.map((item) => [item.id, item]));
  for (const item of a) {
    const previous = byId.get(item.id);
    if (!previous || previous.revision <= item.revision) byId.set(item.id, item);
  }
  return [...byId.values()];
}

export function cacheHomeLists(key: string, recent: OfficeHomeListReply, pinned: OfficeHomeListReply): HomeSnapshot {
  const entry = writeHomeMemory(key);
  const previous = entry.snapshot;
  const latest = previous ? mergeById(previous.items, previous.pinned) : [];
  const keep = (item: OfficeHomeItem) => !stillRemoved(entry.removed, item);
  entry.snapshot = {
    items: preferNewer(recent.items, latest).filter(keep),
    pinned: preferNewer(pinned.items, latest).filter((item) => keep(item) && item.pinnedAt !== null),
    counts: recent.counts,
    asOf: recent.asOf,
  };
  return entry.snapshot;
}

export function updatePinCount(counts: OfficeHomeCounts, delta: number): OfficeHomeCounts {
  return counts.pinned === null || delta === 0 ? counts : { ...counts, pinned: Math.max(0, counts.pinned + delta) };
}

export function cacheHomeRemoval(key: string, item: OfficeHomeItem, revision: number): void {
  const entry = writeHomeMemory(key);
  rememberRemoval(entry.removed, item.id, revision);
  const previous = entry.snapshot;
  if (!previous) return;
  const keep = (row: OfficeHomeItem) => !stillRemoved(entry.removed, row);
  const latest = mergeById(previous.items, previous.pinned).find((row) => row.id === item.id);
  const delta = latest && keep(latest) ? 0 : item.pinnedAt === null ? 0 : -1;
  entry.snapshot = { ...previous, items: previous.items.filter(keep), pinned: previous.pinned.filter(keep), counts: updatePinCount(previous.counts, delta) };
}

export function replaceHomeRow(rows: OfficeHomeItem[], item: OfficeHomeItem, insert: boolean): OfficeHomeItem[] {
  if (rows.some((row) => row.id === item.id)) {
    return rows.map((row) => row.id === item.id && row.revision <= item.revision ? item : row);
  }
  if (!insert) return rows;
  return [...rows, item].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt) || b.id.localeCompare(a.id));
}

export function replacePinnedRow(rows: OfficeHomeItem[], item: OfficeHomeItem): OfficeHomeItem[] {
  if (rows.some((row) => row.id === item.id && row.revision > item.revision)) return rows;
  const others = rows.filter((row) => row.id !== item.id);
  if (item.pinnedAt === null) return others;
  return [...others, item].sort((a, b) => (b.pinnedAt ?? "").localeCompare(a.pinnedAt ?? "") || b.id.localeCompare(a.id));
}

export function cacheHomeRow(key: string, item: OfficeHomeItem, wasPinned: boolean, restored = false): boolean {
  const entry = writeHomeMemory(key);
  if (stillRemoved(entry.removed, item)) return false;
  const previous = entry.snapshot;
  if (!previous) return true;
  const latest = mergeById(previous.items, previous.pinned).find((row) => row.id === item.id);
  if (latest && latest.revision >= item.revision) return latest.revision === item.revision;
  const delta = Number(item.pinnedAt !== null) - Number(latest ? latest.pinnedAt !== null : wasPinned);
  entry.snapshot = {
    ...previous,
    items: replaceHomeRow(previous.items, item, restored).slice(0, 24),
    pinned: replacePinnedRow(previous.pinned, item).slice(0, 24),
    counts: updatePinCount(previous.counts, delta),
  };
  return true;
}

export function clearHomeMemory(): void {
  memory.clear();
}
