import { createWs9RightPanelTabs, type FilesComputer } from "@matrix-os/ui/files-explorer";
import { registerRightPanelTab, rightPanelTabFrom, rightPanelTabs, studioPortsFor } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { createDesktopBrowserPreviewSource } from "../browser/browser-preview-source";
import { nativeFilesProvider } from "../files/Ws9NativeFiles";

let cached: { api: unknown; slot: string; computer: FilesComputer } | null = null;

/**
 * The Files provider for a right-panel computer: only the connected Matrix computer, read through a client
 * bound to its runtime slot (the platform answers for the signed-in computer, so another one would be
 * answered by this one, WS-3 #4193). Other computers get null and the tab says so.
 */
export function desktopPanelComputer(computerId: string): FilesComputer | null {
  const { api, runtimeSlot } = useConnection.getState();
  const slot = runtimeSlot ?? "primary";
  if (!api || computerId !== `computer:${slot}`) return null;
  if (cached?.api !== api || cached.slot !== slot) {
    cached = { api, slot, computer: { id: computerId, name: "Main computer", kind: "cloud", status: "online", provider: nativeFilesProvider(api.forRuntime(slot)) } };
  }
  return cached.computer;
}

/** WS-9 right-panel tabs on Electron: Files (3b.6), Search (3b.14) and Browser preview (3b.15). Idempotent (HMR). */
export function registerDesktopRightPanelTabs(): void {
  const tabs = createWs9RightPanelTabs({
    computerFor: desktopPanelComputer,
    browserPreview: createDesktopBrowserPreviewSource({ ports: (context) => studioPortsFor(context.computerId ?? "") }),
  });
  for (const tab of tabs) if (!rightPanelTabs.get(tab.id)) registerRightPanelTab(rightPanelTabFrom(tab));
}
