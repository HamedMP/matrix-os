import { useCallback, useEffect, useRef, useState } from "react";

export type SimpleLoad<T> =
  | { kind: "loading" }
  /** `stale`: a retry failed, so this is the last data that loaded for the same read. */
  | { kind: "ready"; data: T; stale: boolean }
  | { kind: "error"; offline: boolean };

const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * Loads one Simple mode read; aborts on unmount or when `load` changes. `reload` retries the same read;
 * if that fails after data loaded, the data stays and is marked stale. A different `load` (another
 * result id, another client) starts from loading, so one item's data never shows for another.
 * Changing `refreshVersion` lets a parent retry the same read without remounting it.
 * Errors show generic copy, never the raw error.
 */
export function useSimpleData<T>(load: (signal: AbortSignal) => Promise<T>, refreshVersion = 0): SimpleLoad<T> & { reload: () => void } {
  const [state, setState] = useState<SimpleLoad<T>>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const lastLoad = useRef(load);
  useEffect(() => {
    const controller = new AbortController();
    const sameRead = lastLoad.current === load;
    lastLoad.current = load;
    setState((current) => (sameRead && current.kind === "ready" ? current : { kind: "loading" }));
    load(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ kind: "ready", data, stale: false }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[simple-mode] load failed", error instanceof Error ? error.name : "UnknownError");
        setState((current) => (current.kind === "ready" ? { ...current, stale: true } : { kind: "error", offline: isOffline() }));
      },
    );
    return () => controller.abort();
  }, [load, attempt, refreshVersion]);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  return { ...state, reload };
}
