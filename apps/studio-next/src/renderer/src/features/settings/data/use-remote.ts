import { useCallback, useEffect, useRef, useState } from "react";
import { RECONNECT_EVENT } from "@/shell/commands";
import { isMissingRoute } from "./prefs-api";

const RETRY_MS = 10_000;

export type RemoteStatus = "loading" | "ready" | "missing" | "error";
export interface Remote<T> {
  status: RemoteStatus;
  data: T | null;
  /** Replace the shown value (after a successful write). */
  set(next: T): void;
  reload(): Promise<void>;
}

/** Last value per key, so reopening a page paints at once and refreshes behind. Keys are fixed page ids (bounded). */
const cache = new Map<string, unknown>();
const MAX_KEYS = 32;

function remember(key: string, value: unknown): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > MAX_KEYS) cache.delete(cache.keys().next().value as string);
}

/**
 * One owner document from a gateway route. "missing" means the computer doesn't serve the route
 * (404), so pages can say so plainly instead of showing an error; "error" is a passing failure.
 */
export function useRemote<T>(key: string, load: () => Promise<T>, enabled = true): Remote<T> {
  const cached = cache.get(key) as T | undefined;
  const [state, setState] = useState<{ status: RemoteStatus; data: T | null }>({ status: cached === undefined ? "loading" : "ready", data: cached ?? null });
  const loader = useRef(load);
  loader.current = load;

  const reload = useCallback(async () => {
    try {
      const value = await loader.current();
      remember(key, value);
      setState({ status: "ready", data: value });
    } catch (error: unknown) {
      if (!isMissingRoute(error)) console.warn("[settings] read failed", key, error instanceof Error ? error.message : typeof error);
      setState((previous) => previous.data !== null ? previous : { status: isMissingRoute(error) ? "missing" : "error", data: null });
    }
  }, [key]);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  // A passing failure (gateway blip at launch) recovers by itself: retry every 10 s, on focus and on ⌘⇧R.
  const failed = enabled && state.status === "error";
  useEffect(() => {
    if (!failed) return;
    const retry = () => { if (document.visibilityState === "visible") void reload(); };
    const timer = setInterval(retry, RETRY_MS);
    window.addEventListener("focus", retry);
    window.addEventListener(RECONNECT_EVENT, retry);
    return () => { clearInterval(timer); window.removeEventListener("focus", retry); window.removeEventListener(RECONNECT_EVENT, retry); };
  }, [failed, reload]);

  const set = useCallback((next: T) => {
    remember(key, next);
    setState({ status: "ready", data: next });
  }, [key]);

  return { status: state.status, data: state.data, set, reload };
}
