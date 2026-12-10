import { createGatewayFilesProvider, createWs9RightPanelTabs, type FilesComputer } from "@matrix-os/ui/files-explorer";
import { registerRightPanelTab, rightPanelTabFrom, rightPanelTabs, studioPortsFor } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "@/lib/gateway";
import { createWebBrowserPreviewSource } from "@/components/browser-app/browser-preview-source";

let cached: { gatewayUrl: string; computerId: string; computer: FilesComputer } | null = null;

/**
 * The Files provider for a right-panel computer on Web: this page's gateway. Web Studio's panel context only
 * ever names the computer this page is served by (`webPanelScope`), so the id it passes is that computer.
 */
export function webPanelComputer(computerId: string): FilesComputer | null {
  if (!computerId.startsWith("computer:")) return null;
  const gatewayUrl = getGatewayUrl();
  if (cached?.gatewayUrl !== gatewayUrl || cached.computerId !== computerId) {
    cached = { gatewayUrl, computerId, computer: { id: computerId, name: "Main computer", kind: "cloud", status: "online", provider: createGatewayFilesProvider(gatewayUrl) } };
  }
  return cached.computer;
}

/** WS-9 right-panel tabs on Web: Files (3b.6), Search (3b.14) and Browser preview (3b.15). Idempotent (HMR). */
export function registerWebRightPanelTabs(): void {
  const tabs = createWs9RightPanelTabs({
    computerFor: webPanelComputer,
    browserPreview: createWebBrowserPreviewSource({ ports: (context) => studioPortsFor(context.computerId ?? "") }),
  });
  for (const tab of tabs) if (!rightPanelTabs.get(tab.id)) registerRightPanelTab(rightPanelTabFrom(tab));
}
