import type { OfficeHomeCounts, OfficeHomeItem, OfficeHomeListReply } from "../../matrix-os";

type View = "recent" | "pinned";
type HomeSnapshot = { items: OfficeHomeItem[]; pinned: OfficeHomeItem[]; counts: OfficeHomeCounts; asOf: string; cursors: Record<View, string | null>; recheck?: true };
type Mutation = { kind: "pin" | "remove" | "restore"; item: OfficeHomeItem; wasPinned: boolean };
type HomeMemory = { snapshot?: HomeSnapshot; removed: Map<string, number>; generation: number; mutations: Mutation[] };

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
  const entry = memory.get(key) ?? { removed: new Map<string, number>(), generation: 0, mutations: [] };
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

function preferNewer(reply: OfficeHomeItem[], local: readonly OfficeHomeItem[]): OfficeHomeItem[] {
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

export function cacheHomeLists(key: string, recent: OfficeHomeListReply, pinned: OfficeHomeListReply, generation: number): boolean {
  const entry = writeHomeMemory(key);
  const previous = entry.snapshot;
  const latest = previous ? mergeById(previous.items, previous.pinned) : [];
  const elapsed = entry.generation - generation;
  if (elapsed < 0 || elapsed > entry.mutations.length) return false;
  // A complete Pinned page gives the count even if the separate server count races its row query.
  const counts = pinned.nextCursor === null && pinned.counts.pinned !== null
    ? { ...pinned.counts, pinned: pinned.items.filter((item) => item.pinnedAt !== null).length } : pinned.counts;
  let snapshot: HomeSnapshot = { items: recent.items, pinned: pinned.items, counts, asOf: recent.asOf,
    cursors: { recent: recent.nextCursor, pinned: pinned.nextCursor } };
  for (const mutation of entry.mutations.slice(entry.mutations.length - elapsed)) snapshot = applyMutation(snapshot, mutation);
  const keep = (item: OfficeHomeItem) => !stillRemoved(entry.removed, item);
  const pinnedRows = preferNewer(snapshot.pinned, latest);
  const hiddenPins = pinnedRows.filter((item) => item.pinnedAt !== null && !keep(item)).length;
  publish(key, entry, { ...snapshot, items: preferNewer(snapshot.items, latest).filter(keep),
    pinned: pinnedRows.filter((item) => keep(item) && item.pinnedAt !== null), counts: updatePinCount(snapshot.counts, -hiddenPins) });
  return true;
}

export function cacheHomePage(key: string, view: View, cursor: string, reply: OfficeHomeListReply, generation: number): void {
  const entry = memory.get(key);
  const snapshot = entry?.snapshot;
  if (!entry || !snapshot || entry.generation !== generation || snapshot.cursors[view] !== cursor) return;
  const field = view === "recent" ? "items" : "pinned";
  const rows = reply.items.filter((item) => !stillRemoved(entry.removed, item));
  publish(key, entry, { ...snapshot, [field]: mergeById(rows, snapshot[field]), cursors: { ...snapshot.cursors, [view]: reply.nextCursor } });
}

function updatePinCount(counts: OfficeHomeCounts, delta: number): OfficeHomeCounts {
  return counts.pinned === null || delta === 0 ? counts : { ...counts, pinned: Math.max(0, counts.pinned + delta) };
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
  entry.mutations = [...entry.mutations, mutation].slice(-MUTATION_MAX);
  if (entry.snapshot) publish(key, entry, applyMutation(entry.snapshot, mutation));
}

function applyMutation(previous: HomeSnapshot, { kind, item, wasPinned }: Mutation): HomeSnapshot {
  const latest = mergeById(previous.items, previous.pinned).find((row) => row.id === item.id);
  if (latest && latest.revision > item.revision) return previous;
  const keep = (row: OfficeHomeItem) => row.id !== item.id;
  const listedPin = previous.pinned.some((row) => row.id === item.id && row.pinnedAt !== null);
  const pinnedAfter = kind !== "remove" && item.pinnedAt !== null;
  // An item outside loaded pin pages may already be included in the server count.
  const recheck = !listedPin && previous.cursors.pinned !== null && (wasPinned || pinnedAfter);
  return {
    ...previous,
    items: kind === "remove" ? previous.items.filter(keep) : replaceHomeRow(previous.items, item, kind === "restore"),
    pinned: kind === "remove" ? previous.pinned.filter(keep) : replacePinnedRow(previous.pinned, item),
    ...(recheck ? { recheck: true } : {}),
    counts: updatePinCount(previous.counts, recheck ? 0 : Number(pinnedAfter) - Number(listedPin)),
  };
}

export function clearHomeMemory(): void {
  memory.clear();
}
