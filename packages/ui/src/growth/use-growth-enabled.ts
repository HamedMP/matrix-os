"use client";

import { useEffect, useState } from "react";

/**
 * Whether Studio v2 growth is on for the computer this surface talks to: the
 * gateway mounts `/api/growth/enabled` only with the umbrella on, so a 404 or
 * any failure reads as off (fail closed). swarm-stub: `client.flags.get` from
 * WS-2 once its client lands.
 */
export function useGrowthEnabled(baseUrl: string, credentials: RequestCredentials = "include"): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch(`${baseUrl}/api/growth/enabled`, { credentials, signal: AbortSignal.timeout(5_000) })
      .then(async (response) => {
        if (cancelled || !response.ok) return;
        const body = (await response.json()) as { enabled?: unknown };
        if (!cancelled) setEnabled(body?.enabled === true);
      })
      .catch((error: unknown) => {
        // Off unless the computer says on.
        void error;
      });
    return () => { cancelled = true; };
  }, [baseUrl, credentials]);
  return enabled;
}
