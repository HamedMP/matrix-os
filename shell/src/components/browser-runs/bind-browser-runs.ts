"use client";

import { browserRunsClientFor, createMatrixClient, type BrowserRunsClient } from "@matrix-os/client";
import { bindBrowserRunsClient, bindBrowserViewConnector, type BrowserViewSocket } from "@matrix-os/ui/browser-runs";
import { getGatewayUrl } from "@/lib/gateway";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";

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
 * The live view's socket on the same gateway as the runs client (the tab's computer), with the shell's
 * query-token auth plus the run's single-use ticket (spec 2787 browser-use). The URL resolves asynchronously,
 * so this returns a stand-in that forwards to the real socket and never opens one after an early close.
 */
export function shellBrowserViewConnector(runId: string, ticket: string): BrowserViewSocket {
  let real: WebSocket | null = null;
  let closed = false;
  const socket: BrowserViewSocket = {
    binaryType: "blob",
    onmessage: null,
    onclose: null,
    close() {
      closed = true;
      real?.close();
    },
    // Owner input before the socket opens is dropped, like a tap on a screen that isn't there yet.
    send(data) {
      if (real?.readyState === WebSocket.OPEN) real.send(data);
    },
  };
  void buildAuthenticatedWebSocketUrl(`/ws/browser/runs/${encodeURIComponent(runId)}/view`, { ticket }, { gatewayUrl: getGatewayUrl() }).then((url) => {
    if (closed) return;
    real = new WebSocket(url);
    real.binaryType = "blob";
    real.onmessage = (event) => socket.onmessage?.({ data: event.data });
    real.onclose = () => socket.onclose?.();
  }).catch((error: unknown) => {
    console.warn("[browser-runs] live view socket unavailable", error instanceof Error ? error.name : "UnknownError");
    socket.onclose?.();
  });
  return socket;
}

/**
 * Binds agent browser use to the gateway of the computer this tab shows (same-origin session, `browser.*`
 * operations, the live view socket). Idempotent; a no-op during server rendering.
 */
export function bindShellBrowserRuns(): void {
  if (bound || typeof window === "undefined") return;
  bound = true;
  bindBrowserRunsClient(createShellBrowserRunsClient(getGatewayUrl()));
  bindBrowserViewConnector(shellBrowserViewConnector);
}
