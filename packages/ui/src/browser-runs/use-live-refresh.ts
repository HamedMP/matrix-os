import { useEffect, useEffectEvent } from "react";

/** How often a surface re-reads runs while one can still move, until the WS-2 stream events are wired. */
export const BROWSER_RUNS_REFRESH_MS = 3000;

/**
 * Re-runs `reload` every `intervalMs` while `active`, and stops on unmount or when nothing is active.
 * One timer per surface; no growth.
 */
export function useLiveRefresh(active: boolean, reload: () => void, intervalMs = BROWSER_RUNS_REFRESH_MS): void {
  const tick = useEffectEvent(() => reload());
  useEffect(() => {
    if (!active || intervalMs <= 0) return undefined;
    const timer = setInterval(() => tick(), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
}
