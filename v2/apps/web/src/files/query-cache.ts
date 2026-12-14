import type { FileEntry, FileResult } from "@mos/contracts";

export const cacheLimits = { queries: 240, entries: 6000 } as const;

type Cached = { readonly result: FileResult<unknown>; readonly generation: number };

const results = new Map<string, Cached>();
const generations = new Map<string, number>();
const known = new Map<string, FileEntry>();
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

const trim = <K, V>(map: Map<K, V>, limit: number) => {
  for (const oldest of map.keys()) {
    if (map.size <= limit) return;
    map.delete(oldest);
  }
};

export const subscribeCache = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const generationOf = (key: string) => generations.get(key) ?? 0;

export const cachedResult = (key: string): FileResult<unknown> | undefined => results.get(key)?.result;

export const storeResult = (key: string, result: FileResult<unknown>) => {
  results.delete(key);
  results.set(key, { result, generation: generationOf(key) });
  trim(results, cacheLimits.queries);
  emit();
};

export const rememberEntries = (entries: readonly FileEntry[]) => {
  for (const entry of entries) {
    known.delete(entry.path);
    known.set(entry.path, entry);
  }
  trim(known, cacheLimits.entries);
};

export const knownEntry = (path: string) => known.get(path);

const bump = (key: string) => {
  generations.set(key, generationOf(key) + 1);
  trim(generations, cacheLimits.queries * 2);
};

export const invalidate = (keys: readonly string[]) => {
  for (const key of keys) bump(key);
  emit();
};

export const forgetPaths = (paths: readonly string[]) => {
  for (const path of paths) {
    known.delete(path);
    for (const key of results.keys()) {
      if (key.endsWith(`:${path}`) || key.includes(`:${path}/`)) results.delete(key);
    }
  }
  emit();
};

export const clearCache = () => {
  results.clear();
  known.clear();
  generations.clear();
  emit();
};
