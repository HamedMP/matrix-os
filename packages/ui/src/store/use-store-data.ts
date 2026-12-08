import { useCallback, useEffect, useState } from "react";
import type { StoreConnection } from "@matrix-os/contracts/store";
import { StoreRequestError } from "./store-port.js";

/** Skeletons appear only after 150 ms, so fast loads never flash one (quality bar §8). */
export const STORE_SKELETON_DELAY_MS = 150;

export function useDelayedTrue(active: boolean, delayMs = STORE_SKELETON_DELAY_MS): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) { setShown(false); return; }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return active && shown;
}

export type Loadable<T> =
  | { status: "loading" }
  | { status: "ready"; value: T }
  | { status: "error"; code: StoreRequestError["code"] };

/** Loads once per `key`; a newer key aborts the older request. */
export function useStoreLoad<T>(key: string, load: (signal: AbortSignal) => Promise<T>): [Loadable<T>, () => void] {
  const [state, setState] = useState<{ key: string; attempt: number; value: Loadable<T> }>({ key, attempt: 0, value: { status: "loading" } });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    // A retry of the same key keeps showing the last good value until the new one lands.
    setState(previous => ({ key, attempt, value: previous.key === key && previous.value.status === "ready" ? previous.value : { status: "loading" } }));
    load(controller.signal).then(
      value => { if (!controller.signal.aborted) setState({ key, attempt, value: { status: "ready", value } }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const code = error instanceof StoreRequestError ? error.code : "unknown";
        if (!(error instanceof StoreRequestError)) console.warn("[store] load failed", error instanceof Error ? error.name : "UnknownError");
        setState({ key, attempt, value: { status: "error", code } });
      },
    );
    return () => controller.abort();
    // `load` is recreated each render by callers; the key identifies the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt]);
  const current: Loadable<T> = state.key !== key ? { status: "loading" }
    : state.attempt === attempt || state.value.status === "ready" ? state.value : { status: "loading" };
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  return [current, retry];
}

export type StoreInventory = StoreConnection[] | null;
