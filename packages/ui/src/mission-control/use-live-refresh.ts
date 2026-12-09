import { useEffect, useEffectEvent, useRef, useState } from "react";

export interface LiveRefreshOptions {
  /** Base interval while the source answers. */
  intervalMs?: number;
  /** Ceiling for the backoff while the source keeps failing. */
  maxMs?: number;
  /** True while the last refresh failed: the interval doubles per failure up to `maxMs`. */
  failing?: boolean;
  enabled?: boolean;
}

export const LIVE_REFRESH_MS = 5_000;
export const LIVE_REFRESH_MAX_MS = 60_000;

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/**
 * Bounded poll for mission control until the `agents.stream` mission events reach the client (spec 2782 Data sources):
 * refreshes while the page is visible, backs off while failing, pauses when hidden, resumes at once when shown again,
 * and stops on unmount.
 */
export function useLiveRefresh(refresh: () => void, { intervalMs = LIVE_REFRESH_MS, maxMs = LIVE_REFRESH_MAX_MS, failing = false, enabled = true }: LiveRefreshOptions = {}): void {
  const tick = useEffectEvent(refresh);
  const failures = useRef(0);
  useEffect(() => {
    failures.current = failing ? Math.min(failures.current + 1, 16) : 0;
  }, [failing]);

  useEffect(() => {
    const poll = startLivePoll({ enabled, tick: () => tick(), delayMs: () => Math.min(maxMs, intervalMs * 2 ** failures.current) });
    return () => poll.stop();
  }, [enabled, intervalMs, maxMs]);
}

/** The poll loop behind `useLiveRefresh`, outside React: one timer at a time, paused while the page is hidden. */
export function startLivePoll({ enabled, tick, delayMs }: { enabled: boolean; tick: () => void; delayMs: () => number }): { stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const run = () => {
    timer = null;
    if (!visible()) return;
    tick();
    clear();
    timer = setTimeout(run, delayMs());
  };
  const onVisibility = () => {
    if (visible()) run();
    else clear();
  };
  if (!enabled) return { stop: clear };
  timer = setTimeout(run, delayMs());
  document.addEventListener("visibilitychange", onVisibility);
  return {
    stop: () => {
      clear();
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}

/** A clock that ticks every second unless a fixed `now` is given (tests, stories). */
export function useTickingNow(fixed?: Date, everyMs = 1_000): Date {
  const [now, setNow] = useState(() => fixed ?? new Date());
  useEffect(() => {
    if (fixed) return undefined;
    const timer = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(timer);
  }, [fixed, everyMs]);
  return fixed ?? now;
}
