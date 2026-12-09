import { useSyncExternalStore } from "react";
import type { AgentsInboxComputer, SharedAgentsInbox } from "../../agents/index.js";

/** The inventory fields the Agents binding reads; hosts pass full authorized rows. */
export interface AgentsInventoryRow { runtimeSlot: string; label: string }
export interface AgentsInventoryPage<T> { items: readonly T[]; nextCursor: string | null }

const PAGE_SIZE = 50;
const MAX_PAGES = 4;

/** Every authorized inventory row (first seen per slot), paging with `nextCursor`, at most 200 rows. */
export async function listInventory<T extends AgentsInventoryRow>(
  list: (input: { after?: string; limit: number }, options: { signal: AbortSignal }) => Promise<AgentsInventoryPage<T>>,
  signal: AbortSignal,
): Promise<T[]> {
  const rows = new Map<string, T>();
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await list(after ? { after, limit: PAGE_SIZE } : { limit: PAGE_SIZE }, { signal });
    for (const row of result.items) if (!rows.has(row.runtimeSlot)) rows.set(row.runtimeSlot, row);
    if (!result.nextCursor) break;
    after = result.nextCursor;
  }
  return [...rows.values()];
}

export interface InventoryAgentsSourceOptions<T extends AgentsInventoryRow> {
  /** Today's current-computer source, served until the inventory arrives and kept if it fails. */
  fallback: () => readonly AgentsInboxComputer[];
  list: (signal: AbortSignal) => Promise<readonly T[]>;
  /** One computer bound to this row's slot: its client and socket live until `signal` aborts. */
  bind: (row: T, signal: AbortSignal) => AgentsInboxComputer;
}

export interface InventoryAgentsSource {
  /** Owner or connection changed: abort the previous rows, serve the fallback, load the inventory again. */
  refresh(): void;
  /** Signed out: abort the rows and serve only the fallback. */
  stop(): void;
  /** Changes whenever the inbox was rebuilt, so mounted pages re-read `store()`. */
  getGeneration(): number;
  subscribe(listener: () => void): () => void;
}

/**
 * D63: binds the shared Agents inbox to the authorized inventory, one slot-bound client per row, so a row from
 * another computer reads, retries, launches and streams on that computer.
 */
export function createInventoryAgentsSource<T extends AgentsInventoryRow>(inbox: SharedAgentsInbox, options: InventoryAgentsSourceOptions<T>): InventoryAgentsSource & { rowFor(slot: string): T | null } {
  let controller: AbortController | null = null;
  let generation = 0;
  let inventory: readonly T[] = [];
  const listeners = new Set<() => void>();
  const rebuild = (factory: () => readonly AgentsInboxComputer[]) => {
    inbox.reset(factory);
    generation += 1;
    for (const listener of listeners) listener();
  };
  return {
    rowFor: slot => inventory.find(row => row.runtimeSlot === slot) ?? null,
    refresh() {
      controller?.abort();
      const current = new AbortController();
      controller = current;
      inventory = [];
      rebuild(options.fallback);
      options.list(current.signal).then((rows) => {
        if (current.signal.aborted || rows.length === 0) return;
        inventory = rows.slice(0, MAX_PAGES * PAGE_SIZE);
        rebuild(() => rows.map((row) => options.bind(row, current.signal)));
      }).catch((error: unknown) => {
        if (current.signal.aborted) return;
        console.warn("[agents] computer inventory unavailable:", error instanceof Error ? error.name : "UnknownError");
      });
    },
    stop() {
      controller?.abort();
      controller = null;
      // The previous owner's rows must not stay readable after sign-out.
      inventory = [];
      rebuild(options.fallback);
    },
    getGeneration: () => generation,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** Re-renders when the source rebuilt the inbox; key a page on it or call it before reading `store()`. */
export function useAgentsSourceGeneration(source: InventoryAgentsSource): number {
  return useSyncExternalStore(source.subscribe, source.getGeneration, source.getGeneration);
}
