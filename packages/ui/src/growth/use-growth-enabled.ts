"use client";

import { useEffect, useMemo, useState } from "react";

type AvailabilityProbe = (signal: AbortSignal) => Promise<{ enabled: boolean }>;

/** A positive reply belongs to this computer and session's current probe. */
export function useGrowthEnabled(read: AvailabilityProbe | null): boolean {
  const probe = useMemo(() => ({ read }), [read]);
  const [verified, setVerified] = useState<typeof probe | null>(null);

  useEffect(() => {
    if (!probe.read) return;
    const controller = new AbortController();
    void probe.read(controller.signal).then(result => {
      if (!controller.signal.aborted && result.enabled) setVerified(probe);
    }, (error: unknown) => {
      if (!controller.signal.aborted) {
        console.warn("[growth] availability check failed", error instanceof Error ? error.name : "unknown");
      }
    });
    return () => controller.abort();
  }, [probe]);

  return verified === probe;
}
