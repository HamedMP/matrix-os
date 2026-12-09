import { useCallback, useState } from "react";

export interface MissionAction {
  /** The key of the action in flight, so only its button shows busy. */
  busy: string | null;
  /** A fixed, safe sentence; server error text is never shown. */
  error: string | null;
  run: (key: string, action: () => Promise<unknown>, failure: string, onDone?: () => void) => void;
}

/** Runs one mutation at a time; local state changes only after the server confirms (CLAUDE.md destructive-UI rule). */
export function useMissionAction(): MissionAction {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback((key: string, action: () => Promise<unknown>, failure: string, onDone?: () => void) => {
    setBusy(key);
    setError(null);
    action().then(
      () => { setBusy(null); onDone?.(); },
      (cause: unknown) => {
        console.warn("[mission-control] action failed", key, cause instanceof Error ? cause.name : "UnknownError");
        setBusy(null);
        setError(failure);
      },
    );
  }, []);
  return { busy, error, run };
}
