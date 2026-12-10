import { studioHost, tabSurfaces, resolveTabSurface } from "@matrix-os/ui/studio";
import { FILES_WORKSPACE_TAB_SPEC, useTabs } from "../../stores/tabs";
import { useFilesNavigation } from "../../stores/files-navigation";
import { useConnection } from "../../stores/connection";
import { useUi } from "../../stores/ui";
import { isSettingsSectionId } from "../settings/SettingsView";

/**
 * Binds the shared StudioHost to Electron's tab workspace (program D13): `openTab` opens a "studio"
 * tab rendered from the registered surface; `openSettings` opens Settings at that section when it
 * exists there, else Settings' default page.
 */
export function bindDesktopStudioHost(options: { openRightPanel?: (tabId: string) => void } = {}): () => void {
  return studioHost.bind({
    ...(options.openRightPanel ? { openRightPanel: options.openRightPanel } : {}),
    openTab(ref, options) {
      const surface = resolveTabSurface(ref, tabSurfaces.list());
      const previous = useTabs.getState().activeTabId;
      // A chat ref (e.g. WS-5's "Open Matrix chat") opens that conversation in the Chat surface, not a studio tab.
      if (ref.kind === "chat") useTabs.getState().openTab({ kind: "chat", title: options?.title ?? "Chat", chatId: ref.chatId, chatView: "conversation", closable: false });
      // The builtin Browser is Electron's native Browser tab (WS-9 84.4 Take control), not a registered surface.
      else if (ref.kind === "builtin" && ref.path === "__browser__") useTabs.getState().openTab({ kind: "browser", title: options?.title ?? "Browser" });
      else useTabs.getState().openTab({ kind: "studio", title: options?.title ?? surface?.title ?? "Studio", studioRef: ref });
      // focus:false opens in the background. Electron has no split view yet: split placements open a tab.
      if (options?.focus === false && previous) useTabs.getState().focusTab(previous);
    },
    openFile(computerId, path) {
      // Files opens on the current computer; another computer's files arrive with WS-9's per-computer provider.
      if (computerId !== `computer:${useConnection.getState().runtimeSlot ?? "primary"}`) {
        console.warn("[studio] openFile for another computer is not available yet");
        return;
      }
      useFilesNavigation.getState().navigate(path);
      useTabs.getState().openTab(FILES_WORKSPACE_TAB_SPEC);
    },
    openSettings(pageId, options) {
      if (isSettingsSectionId(pageId)) useUi.getState().requestSettingsSection(pageId, options);
      useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    },
  });
}
