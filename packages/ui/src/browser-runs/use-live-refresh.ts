import { useEffect, useEffectEvent, useState } from "react";
import type { SectionResourceStatus } from "../studio-section/use-section-resource.js";

/** How often a surface re-reads runs while one can still move, until the WS-2 stream events are wired. */
export const BROWSER_RUNS_REFRESH_MS = 3000;
/** The slowest a failing surface retries (3 → 6 → 12 → 24 → 30 s). */
export const BROWSER_RUNS_MAX_BACKOFF_MS = 30_000;

/**
 * Re-runs `reload` every `intervalMs` while `active` and the page is visible, and stops on unmount or when
 * nothing is active. One timer per surface; no growth.
 */
export function useLiveRefresh(active: boolean, reload: () => void, intervalMs = BROWSER_RUNS_REFRESH_MS): void {
  const tick = useEffectEvent(() => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    reload();
  });
  useEffect(() => {
    if (!active || intervalMs <= 0) return undefined;
    const timer = setInterval(() => tick(), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
}

export interface RefreshHealth {
  /** The last settled load failed: keep the stale banner up through the next reload's `loading`. */
  failing: boolean;
  /** The refresh interval, backed off while loads keep failing. */
  intervalMs: number;
}

/**
 * Follows a resource's settled status across reloads, so the stale banner doesn't flicker every tick, and
 * doubles the refresh interval per consecutive failure up to 30 s.
 */
export function useRefreshHealth(status: SectionResourceStatus, baseMs = BROWSER_RUNS_REFRESH_MS): RefreshHealth {
  const [seen, setSeen] = useState<{ status: SectionResourceStatus; failures: number }>({ status, failures: status === "error" ? 1 : 0 });
  if (status !== seen.status) {
    const failures = status === "error" ? seen.failures + 1 : status === "ready" ? 0 : seen.failures;
    setSeen({ status, failures });
  }
  const failures = status === seen.status ? seen.failures : status === "error" ? seen.failures + 1 : status === "ready" ? 0 : seen.failures;
  const intervalMs = baseMs <= 0 ? baseMs : Math.min(baseMs * 2 ** failures, BROWSER_RUNS_MAX_BACKOFF_MS);
  return { failing: failures > 0, intervalMs };
}
