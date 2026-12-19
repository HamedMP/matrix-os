"use client";

import { useMemo } from "react";
import { LiveControlSettingsConflict, LiveControlSettingsPanel, type LiveControlSettingsClient } from "@matrix-os/ui/live-control";
import { getGatewayUrl } from "@/lib/gateway";

const REQUEST_TIMEOUT_MS = 10_000;

/** Settings · Live Control on the web shell: the shared panel over the gateway's settings route. */
export function LiveControlSection() {
  const gateway = getGatewayUrl();
  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- the panel reloads when its client identity changes
  const client = useMemo<LiveControlSettingsClient>(() => {
    const request = async (init: RequestInit, signal: AbortSignal) => {
      const response = await fetch(`${gateway}/api/live-control/settings`, {
        ...init, credentials: "same-origin", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
      if (response.status === 409) throw new LiveControlSettingsConflict();
      if (!response.ok) throw new Error("Live Control settings unavailable");
      return response.json() as Promise<unknown>;
    };
    return {
      load: (signal) => request({ method: "GET" }, signal),
      save: (settings, signal) => request({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(settings) }, signal),
    };
  }, [gateway]);
  return <LiveControlSettingsPanel client={client} />;
}
