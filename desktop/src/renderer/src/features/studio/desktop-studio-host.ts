import { studioHost, tabSurfaces, resolveTabSurface } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import { isSettingsSectionId } from "../settings/SettingsView";

/**
 * Binds the shared StudioHost to Electron's tab workspace (program D13): `openTab` opens a "studio"
 * tab rendered from the registered surface, or canonical Chat for the current runtime.
 * `openSettings` opens Settings at that section when it
 * exists there, else Settings' default page.
 */
export function bindDesktopStudioHost(): () => void {
  return studioHost.bind({
    openTab(ref, options) {
      const tabs = useTabs.getState();
      const previous = tabs.activeTabId;
      if (ref.kind === "chat") {
        const { status, userId, api, runtimeSlot } = useConnection.getState();
        if (status !== "signed-in" || !userId || !api || ref.computerId !== `computer:${runtimeSlot}`) return;
        tabs.openTab({ kind: "chat", title: options?.title ?? "Chat", chatId: ref.chatId, chatView: "conversation", closable: false });
      } else {
        const surface = resolveTabSurface(ref, tabSurfaces.list());
        tabs.openTab({ kind: "studio", title: options?.title ?? surface?.title ?? "Studio", studioRef: ref });
      }
      // focus:false opens in the background. Electron has no split view yet: split placements open a tab.
      if (options?.focus === false && previous) tabs.focusTab(previous);
    },
    openSettings(pageId) {
      if (isSettingsSectionId(pageId)) useUi.getState().requestSettingsSection(pageId);
      useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    },
  });
}
