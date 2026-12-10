import { useCallback, useEffect, useEffectEvent, useState } from "react";

export type SectionResourceStatus = "loading" | "ready" | "error";

export interface SectionResource<T> {
  status: SectionResourceStatus;
  /** The last good value; kept through a failed refresh so a partial failure never blanks the screen. */
  data: T | null;
  /** A refresh failed after data loaded. A retry clears this only when it succeeds. */
  stale: boolean;
  /** True once loading has run past 150 ms (skeletons never flash; quality bar §8). */
  slow: boolean;
  reload: () => void;
}

export const SECTION_SKELETON_DELAY_MS = 150;

/**
 * Loads one section resource through its typed client. Aborts the in-flight call on unmount or
 * reload, and ignores results from superseded calls.
 */
export function useSectionResource<T>(load: (signal: AbortSignal) => Promise<T>, key: string): SectionResource<T> {
  const [state, setState] = useState<Omit<SectionResource<T>, "reload">>({ status: "loading", data: null, slow: false, stale: false });
  const [attempt, setAttempt] = useState(0);
  const run = useEffectEvent((signal: AbortSignal) => load(signal));

  useEffect(() => {
    const controller = new AbortController();
    setState((prev) => ({ ...prev, status: "loading", slow: false }));
    const timer = setTimeout(() => {
      if (!controller.signal.aborted) setState((prev) => (prev.status === "loading" ? { ...prev, slow: true } : prev));
    }, SECTION_SKELETON_DELAY_MS);
    run(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ status: "ready", data, slow: false, stale: false }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[studio-section] load failed", error instanceof Error ? error.name : "UnknownError");
        setState((prev) => ({ ...prev, status: "error", slow: false, stale: prev.data !== null }));
      },
    ).finally(() => clearTimeout(timer));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, reload };
}
