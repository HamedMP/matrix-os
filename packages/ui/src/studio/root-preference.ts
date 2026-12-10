import { useSyncExternalStore } from "react";

/**
 * One owner preference painted as an attribute on <html> (Settings › Appearance › Layout: Density, Text
 * size). The default leaves the root unmarked so Figma's tokens apply as generated. The value lives in
 * localStorage until herdr-parity's owner UI config (~/system/ui, owner-global) exists, follows other
 * windows through the storage event, and stays in memory where storage throws (sandboxed documents).
 */
export interface RootPreference<T extends string> {
  use(): [T, (next: T) => void];
  set(next: T): void;
  apply(root: HTMLElement, value: T | null): void;
  resetForTests(): void;
}

export function createRootPreference<T extends string>(options: {
  name: string;
  storageKey: string;
  attribute: string;
  ids: readonly T[];
  defaultId: T;
}): RootPreference<T> {
  const { name, storageKey, attribute, ids, defaultId } = options;
  const parse = (value: unknown): T | null => (ids.includes(value as T) ? (value as T) : null);
  const storage = (): Storage | null => (typeof window === "undefined" ? null : window.localStorage);
  let current: T | null = null;
  const listeners = new Set<() => void>();

  const readStored = (): T => {
    try {
      return parse(storage()?.getItem(storageKey)) ?? defaultId;
    } catch (error) {
      console.warn(`[studio-${name}] stored value unreadable:`, error instanceof Error ? error.name : "UnknownError");
      return defaultId;
    }
  };
  const snapshot = (): T => (current ??= readStored());
  const publish = (next: T) => {
    if (next === current) return;
    current = next;
    for (const listener of listeners) listener();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey) publish(parse(event.newValue) ?? defaultId);
  };
  const subscribe = (listener: () => void) => {
    if (listeners.size === 0 && typeof window !== "undefined") window.addEventListener("storage", onStorage);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
    };
  };
  const set = (next: T) => {
    try {
      if (next === defaultId) storage()?.removeItem(storageKey);
      else storage()?.setItem(storageKey, next);
    } catch (error) {
      console.warn(`[studio-${name}] not saved:`, error instanceof Error ? error.name : "UnknownError");
    }
    publish(next);
  };

  return {
    use: () => [useSyncExternalStore(subscribe, snapshot, () => defaultId), set],
    set,
    apply(root, value) {
      if (!value || value === defaultId) root.removeAttribute(attribute);
      else root.setAttribute(attribute, value);
    },
    resetForTests() {
      current = null;
    },
  };
}
