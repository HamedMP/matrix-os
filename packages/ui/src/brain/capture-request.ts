import { useEffect, useState, useSyncExternalStore } from "react";

export const BRAIN_CAPTURE_SHORTCUT = "Mod+Shift+C";

/**
 * A pending "open Brain capture" request from the app-wide ⌘⇧C (Electron menu accelerator, Web global
 * shortcut; contract D9). The Brain surface takes it once, so reopening the tab later never re-opens
 * the overlay by itself.
 */
let pending = 0;
let taken = 0;
const listeners = new Set<() => void>();

export function requestBrainCapture(): void {
  pending += 1;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Returns a fresh key each time a new capture request arrives while this tab is mounted (or was waiting). */
export function useBrainCaptureRequest(): string | null {
  const current = useSyncExternalStore(subscribe, () => pending, () => pending);
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    if (current > taken) {
      taken = current;
      setKey(`shortcut:${current}`);
    }
  }, [current]);
  return key;
}
