import { useMemo } from "react";
import { DiscoverApp, createDiscoveryClient, type DiscoveryClient } from "@matrix-os/ui/discovery";
import "@matrix-os/ui/discovery.css";
import type { DiscoveryView } from "@matrix-os/contracts/discovery";
import { buildGatewayUrl } from "../../lib/api";
import { useConnection } from "../../stores/connection";

/** A Discover client bound to the connected Matrix computer and its runtime slot; recreated on account or computer switches. */
export function useDesktopDiscoveryClient(): DiscoveryClient | null {
  const api = useConnection((state) => state.api);
  const slot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const bound = useMemo(() => (api
    ? { generation: authGeneration, client: createDiscoveryClient({ baseUrl: api.baseUrl, resolveUrl: (path) => buildGatewayUrl(api.baseUrl, path, slot) }) }
    : null), [api, slot, authGeneration]);
  return bound?.client ?? null;
}

/** Discover on Electron Desktop (the reference surface). Capture is available here (C1). */
export default function DiscoveryRoute({ initialView, studio = false }: { initialView?: DiscoveryView; studio?: boolean }) {
  const client = useDesktopDiscoveryClient();
  if (!client) return <div className="m-auto text-sm text-[var(--text-tertiary)]">Connect to your Matrix computer to open Discover.</div>;
  return <div className="h-full min-h-0" data-testid="discover-route"><DiscoverApp client={client} captureAvailable studio={studio} {...(initialView ? { initialView } : {})} /></div>;
}
