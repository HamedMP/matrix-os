"use client";

import { browserRunsClientFor } from "@matrix-os/client";
import { bindBrowserRunsClient, bindBrowserViewConnector, type BrowserViewSocket } from "@matrix-os/ui/browser-runs";
import { getShellMatrixClient } from "@/lib/matrix-client";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";

let bound = false;

/**
 * The live view's socket on the gateway that served this page, with the shell's query-token auth plus the
 * run's single-use ticket (spec 2787 browser-use). The URL resolves asynchronously, so this returns a
 * stand-in that forwards to the real socket and never opens one after an early close.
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
  void buildAuthenticatedWebSocketUrl(`/ws/browser/runs/${encodeURIComponent(runId)}/view`, { ticket }).then((url) => {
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
 * Binds agent browser use to the gateway that served this page (same-origin session, `browser.*`
 * operations, the live view socket). Idempotent; a no-op during server rendering.
 */
export function bindShellBrowserRuns(): void {
  if (bound || typeof window === "undefined") return;
  bound = true;
  // MatrixClient.call goes to the gateway that served this page (the computer the user is on).
  bindBrowserRunsClient(browserRunsClientFor(getShellMatrixClient()));
  bindBrowserViewConnector(shellBrowserViewConnector);
}
