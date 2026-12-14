import { useSyncExternalStore } from "react";

let copied: readonly string[] = [];
const listeners = new Set<() => void>();

export const copyEntries = (paths: readonly string[]) => {
  copied = paths.slice(0, 500);
  for (const listener of listeners) listener();
};

export const copiedEntries = () => copied;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useCopiedEntries = () => useSyncExternalStore(subscribe, copiedEntries);
