"use client";

import { useQuery } from "@tanstack/react-query";
import { getGatewayUrl } from "@/lib/gateway";
import { webRuntimeComputerId } from "@/components/studio/web-panel-scope";

const SYSTEM_INFO_TIMEOUT_MS = 10_000;

/**
 * The Matrix computer this page is served by (`computer:<runtimeSlot>`), or null until `/api/system/info`
 * answers or when its answer is unreadable, so nothing is bound to a guessed computer.
 */
export function useWebRuntimeComputerId(): string | null {
  const info = useQuery({
    queryKey: ["web-runtime-computer", getGatewayUrl()],
    queryFn: async () => {
      const response = await fetch(`${getGatewayUrl()}/api/system/info`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(SYSTEM_INFO_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      return webRuntimeComputerId(await response.json());
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: 2,
  });
  return info.data ?? null;
}
