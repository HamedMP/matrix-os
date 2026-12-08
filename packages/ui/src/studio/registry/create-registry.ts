import { useSyncExternalStore } from "react";

/** Every Studio registry holds at most 200 entries (spec 2781 §9). */
export const STUDIO_REGISTRY_CAP = 200;
/** Mounted consumers per registry (one listener each). */
export const MAX_REGISTRY_LISTENERS = 512;

const ID = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

export interface Registry<T extends { id: string }> {
  readonly name: string;
  /** Adds an entry and returns its unregister function. Throws on a duplicate id or the 201st entry. */
  register(entry: T): () => void;
  list(): readonly T[];
  get(id: string): T | undefined;
  subscribe(listener: () => void): () => void;
  /** Test helper: removes every entry. */
  clear(): void;
}

export function createRegistry<T extends { id: string }>(name: string, order?: (a: T, b: T) => number): Registry<T> {
  const entries = new Map<string, T>();
  const listeners = new Set<() => void>();
  let snapshot: readonly T[] = [];
  const publish = () => {
    const values = [...entries.values()];
    snapshot = order ? values.sort(order) : values;
    for (const listener of [...listeners]) listener();
  };
  return {
    name,
    register(entry) {
      if (!ID.test(entry.id)) throw new Error(`[studio:${name}] invalid id "${entry.id}"`);
      if (entries.has(entry.id)) throw new Error(`[studio:${name}] duplicate id "${entry.id}"`);
      if (entries.size >= STUDIO_REGISTRY_CAP) throw new Error(`[studio:${name}] registry is full (${STUDIO_REGISTRY_CAP})`);
      entries.set(entry.id, entry);
      publish();
      return () => {
        if (entries.get(entry.id) !== entry) return;
        entries.delete(entry.id);
        publish();
      };
    },
    list: () => snapshot,
    get: (id) => entries.get(id),
    subscribe(listener) {
      // Bounded like the entries: each mounted consumer holds one listener and drops it on unmount.
      if (listeners.size >= MAX_REGISTRY_LISTENERS && !listeners.has(listener)) {
        console.warn(`[studio] ${name} registry: listener limit (${MAX_REGISTRY_LISTENERS}) reached; this consumer will not update`);
        return () => undefined;
      }
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear() {
      entries.clear();
      publish();
    },
  };
}

/** Subscribes a component to a registry; the snapshot array is stable between changes. */
export function useRegistry<T extends { id: string }>(registry: Registry<T>): readonly T[] {
  return useSyncExternalStore(registry.subscribe, registry.list, registry.list);
}
