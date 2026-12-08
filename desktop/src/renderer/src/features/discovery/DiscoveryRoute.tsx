import { useMemo } from "react";
import { DiscoverApp, createDiscoveryClient } from "@matrix-os/ui/discovery";
import "@matrix-os/ui/discovery.css";
import { buildGatewayUrl } from "../../lib/api";
import { useConnection } from "../../stores/connection";

/** Discover on Electron Desktop (the reference surface). Capture is available here (C1). */
export default function DiscoveryRoute() {
  const api = useConnection((state) => state.api);
  const slot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const client = useMemo(() => {
    if (!api) return null;
    void authGeneration;
    return createDiscoveryClient({ baseUrl: api.baseUrl, resolveUrl: (path) => buildGatewayUrl(api.baseUrl, path, slot) });
  }, [api, slot, authGeneration]);
  if (!client) return <div className="m-auto text-sm text-[var(--text-tertiary)]">Connect to your Matrix computer to open Discover.</div>;
  return <div className="h-full min-h-0" data-testid="discover-route"><DiscoverApp client={client} captureAvailable /></div>;
}
