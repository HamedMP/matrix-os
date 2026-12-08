import { studioHost, tabSurfaces, resolveTabSurface } from "@matrix-os/ui/studio";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import { isSettingsSectionId } from "../settings/SettingsView";

/**
 * Binds the shared StudioHost to Electron's tab workspace (program D13): `openTab` opens a "studio"
 * tab rendered from the registered surface; `openSettings` opens Settings at that section when it
 * exists there, else Settings' default page.
 */
export function bindDesktopStudioHost(): () => void {
  return studioHost.bind({
    openTab(ref, options) {
      const surface = resolveTabSurface(ref, tabSurfaces.list());
      const previous = useTabs.getState().activeTabId;
      useTabs.getState().openTab({ kind: "studio", title: options?.title ?? surface?.title ?? "Studio", studioRef: ref });
      // focus:false opens in the background. Electron has no split view yet: split placements open a tab.
      if (options?.focus === false && previous) useTabs.getState().focusTab(previous);
    },
    openSettings(pageId) {
      if (isSettingsSectionId(pageId)) useUi.getState().requestSettingsSection(pageId);
      useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    },
  });
}
