import type { ComputerId } from "@mos/contracts";
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let scope: ComputerId | null = null;

export const setSettingsScope = (next: ComputerId | null) => {
  scope = next;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useSettingsScope = () => useSyncExternalStore(subscribe, () => scope);
