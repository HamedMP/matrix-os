import { useEffect, useEffectEvent, useState } from "react";

export interface LiveRefreshOptions {
  /** Base interval while the source answers. */
  intervalMs?: number;
  /** Ceiling for the backoff while the source keeps failing. */
  maxMs?: number;
  /** True while the last settled refresh failed: each failed tick doubles the interval, up to `maxMs`. */
  failing?: boolean;
  /** True while a load is in flight: the tick is skipped so a slow read is never aborted by the next one. */
  busy?: boolean;
  enabled?: boolean;
}

export const LIVE_REFRESH_MS = 5_000;
export const LIVE_REFRESH_MAX_MS = 60_000;
const MAX_DOUBLINGS = 16;

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/**
 * Bounded poll for mission control until the `agents.stream` mission events reach the client (spec 2782 Data sources):
 * refreshes while the page is visible and no load is in flight, backs off while failing, pauses when hidden, resumes
 * at once when shown again, and stops on unmount.
 */
export function useLiveRefresh(refresh: () => void, { intervalMs = LIVE_REFRESH_MS, maxMs = LIVE_REFRESH_MAX_MS, failing = false, busy = false, enabled = true }: LiveRefreshOptions = {}): void {
  const tick = useEffectEvent(refresh);
  // Read at tick time, so the poll sees the state the last load settled in, not a flip during a reload.
  const sample = useEffectEvent(() => ({ busy, failing }));
  useEffect(() => {
    const poll = startLivePoll({ enabled, tick: () => tick(), state: () => sample(), intervalMs, maxMs });
    return () => poll.stop();
  }, [enabled, intervalMs, maxMs]);
}

/** The poll loop behind `useLiveRefresh`, outside React: one timer at a time, paused while the page is hidden. */
export function startLivePoll({ enabled, tick, state, intervalMs, maxMs }: {
  enabled: boolean; tick: () => void; state: () => { busy: boolean; failing: boolean }; intervalMs: number; maxMs: number;
}): { stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    clear();
    timer = setTimeout(run, Math.min(maxMs, intervalMs * 2 ** failures));
  };
  const run = () => {
    timer = null;
    if (!visible()) return;
    const { busy, failing } = state();
    // A load still in flight is left to finish; the next tick checks again.
    if (busy) {
      schedule();
      return;
    }
    failures = failing ? Math.min(failures + 1, MAX_DOUBLINGS) : 0;
    tick();
    schedule();
  };
  const onVisibility = () => {
    if (visible()) run();
    else clear();
  };
  if (!enabled) return { stop: clear };
  schedule();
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
