import { useSyncExternalStore } from "react";

/**
 * The connected computer's name for Web Desktop window chrome (Figma 8.3 / D-13). The top bar's
 * computer menu already loads the inventory, so it publishes the name here instead of every window
 * fetching it again. Null until known.
 */
let label: string | null = null;
// One listener per mounted window header; bounded so a leaked subscriber cannot grow it forever.
const MAX_LISTENERS = 256;
const listeners = new Set<() => void>();

export function setWebComputerLabel(next: string | null): void {
  if (label === next) return;
  label = next;
  for (const listener of [...listeners]) listener();
}

export function useWebComputerLabel(): string | null {
  return useSyncExternalStore(
    (listener) => {
      if (listeners.size >= MAX_LISTENERS && !listeners.has(listener)) {
        console.warn("[desktop] computer label listener limit reached; this window will not update");
        return () => undefined;
      }
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => label,
    () => null,
  );
}
