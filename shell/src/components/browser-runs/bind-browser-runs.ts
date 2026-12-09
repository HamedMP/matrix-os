"use client";

import { browserRunsClientFor, createMatrixClient, type BrowserRunsClient } from "@matrix-os/client";
import { bindBrowserRunsClient } from "@matrix-os/ui/browser-runs";
import { getGatewayUrl } from "@/lib/gateway";

/**
 * A browser-runs client for one gateway URL. The URL keeps the tab's `/vm/<handle>` prefix (see
 * `getGatewayUrl`), so a tab showing another computer reads and changes that computer's runs and access.
 */
export function createShellBrowserRunsClient(gatewayUrl: string, fetcher?: typeof fetch): BrowserRunsClient {
  return browserRunsClientFor(createMatrixClient({
    platformUrl: "", gatewayUrl, auth: { kind: "session" }, ...(fetcher ? { fetch: fetcher } : {}),
  }));
}

let bound = false;

/**
 * Binds agent browser use to the gateway of the computer this tab shows (same-origin session, `browser.*`
 * operations). Idempotent; a no-op during server rendering.
 */
export function bindShellBrowserRuns(): void {
  if (bound || typeof window === "undefined") return;
  bound = true;
  bindBrowserRunsClient(createShellBrowserRunsClient(getGatewayUrl()));
}
