import { useSyncExternalStore } from "react";

/** Figma section 52: Studio (technical) or Simple (non-technical) presentation of the same shell. */
export type StudioMode = "studio" | "simple";

const STORAGE_KEY = "matrix.studio.mode.v1";
const listeners = new Set<() => void>();

/**
 * The mode as stored for the next launch. Skeleton persistence (owner priority, 2026-12-09): this device's
 * storage, in both hosts. Per-account sync across Web and Electron follows the D66 account-preference pattern.
 */
export function readStoredStudioMode(): StudioMode {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === "simple" ? "simple" : "studio";
  } catch (err: unknown) {
    console.warn("[studio] mode storage unavailable", err instanceof Error ? err.name : "unknown");
    return "studio";
  }
}

let current: StudioMode = readStoredStudioMode();

export function setStudioMode(mode: StudioMode): void {
  if (mode === current) return;
  current = mode;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, mode);
  } catch (err: unknown) {
    console.warn("[studio] mode not saved", err instanceof Error ? err.name : "unknown");
  }
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For registered components and both hosts: the current mode and a setter. */
export function useStudioMode(): { mode: StudioMode; setMode: (mode: StudioMode) => void } {
  const mode = useSyncExternalStore(subscribe, () => current, () => "studio" as StudioMode);
  return { mode, setMode: setStudioMode };
}
