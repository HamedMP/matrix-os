import { createGatewayGrowthClient, type GatewayGrowthClient } from "@matrix-os/ui/growth";
import { buildGatewayUrl } from "../../lib/api";

/**
 * WS-16 growth reads and actions for the signed-in account on the selected computer (requests/ws16-ws3-growth-banner-
 * host.md). Requests go to the platform host, where the trusted core injects the Authorization header, and carry the
 * selected computer the same way every other gateway call does (buildGatewayUrl). This module never sees a credential.
 */
export function desktopGrowthClient(platformHost: string, runtimeSlot: string): GatewayGrowthClient {
  const base = platformHost.replace(/\/$/, "");
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = url.startsWith(base) ? url.slice(base.length) : url;
    return fetch(buildGatewayUrl(base, path, runtimeSlot), init);
  }) as typeof fetch;
  return createGatewayGrowthClient({ baseUrl: base, fetchImpl });
}
