import { useEffect, useState } from "react";

export type SimpleLoad<T> = { kind: "loading" } | { kind: "ready"; data: T } | { kind: "error" };

/** Loads one Simple mode read; aborts on unmount or when `load` changes. Errors show generic copy. */
export function useSimpleData<T>(load: (signal: AbortSignal) => Promise<T>): SimpleLoad<T> {
  const [state, setState] = useState<SimpleLoad<T>>({ kind: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "loading" });
    load(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ kind: "ready", data }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[simple-mode] load failed", error instanceof Error ? error.name : "UnknownError");
        setState({ kind: "error" });
      },
    );
    return () => controller.abort();
  }, [load]);
  return state;
}
