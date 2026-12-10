import { useSyncExternalStore } from "react";

/** A one-value store with a bounded listener set: a chosen run travels to a surface that has no route parameter. */
function runSlot() {
  const MAX_LISTENERS = 32;
  let value: string | null = null;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    if (listeners.size >= MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  return {
    set(runId: string): void {
      value = runId;
      for (const listener of listeners) listener();
    },
    use(): string | null {
      return useSyncExternalStore(subscribe, () => value, () => null);
    },
  };
}

/**
 * The run a Watch, Steps or Take control asked to show: the Browser runs tab, and the Browser when the run
 * drives its window (FollowedRunGate).
 */
const watched = runSlot();
export function focusBrowserRun(runId: string): void { watched.set(runId); }
export function useFocusedBrowserRun(): string | null { return watched.use(); }

/**
 * The run Chat's Review asked the right panel's Agent browser tab to follow (Figma 84.3). Separate from
 * the watched run, so reviewing never turns an open Browser into the run's view.
 */
const reviewed = runSlot();
export function showRunInAgentPanel(runId: string): void { reviewed.set(runId); }
export function useAgentPanelRun(): string | null { return reviewed.use(); }
