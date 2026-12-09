import type { BrowserViewConnector, BrowserViewSocket } from "@matrix-os/ui/browser-runs";

/** `WS /ws/browser/runs/:runId/view` on the selected computer, as the terminal events socket addresses it. */
export function browserViewWsUrl(baseUrl: string, runtimeSlot: string, runId: string, ticket: string): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, "").replace(/^http/, "ws")}/ws/browser/runs/${encodeURIComponent(runId)}/view`);
  url.searchParams.set("ticket", ticket);
  if (runtimeSlot !== "primary") url.searchParams.set("runtime", runtimeSlot);
  return url.toString();
}

/** Electron Desktop's live-view connector for the signed-in computer (spec 2787 browser-use, V3). */
export function desktopBrowserViewConnector(baseUrl: string, runtimeSlot: string): BrowserViewConnector {
  return (runId, ticket) => new WebSocket(browserViewWsUrl(baseUrl, runtimeSlot, runId, ticket)) as unknown as BrowserViewSocket;
}
