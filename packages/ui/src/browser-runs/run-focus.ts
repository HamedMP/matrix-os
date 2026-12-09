import { useSyncExternalStore } from "react";

/**
 * The run a Watch or Steps action asked to show. Chat opens the Browser runs tab, which has no route
 * parameter, so the chosen run travels through this one-slot store. One value, a bounded listener set.
 */
const MAX_LISTENERS = 32;
let focused: string | null = null;
const listeners = new Set<() => void>();

export function focusBrowserRun(runId: string): void {
  focused = runId;
  for (const listener of listeners) listener();
}

export function useFocusedBrowserRun(): string | null {
  return useSyncExternalStore(
    (listener) => {
      if (listeners.size >= MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => focused,
    () => null,
  );
}
