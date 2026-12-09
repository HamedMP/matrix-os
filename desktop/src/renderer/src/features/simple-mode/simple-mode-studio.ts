import { isSimpleTabRef, registerSimpleModeStudio } from "@matrix-os/ui/simple-mode";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useTabs } from "../../stores/tabs";

/** Electron Desktop: Simple mode (Figma 52) and Studio Schedules / Tasks (3e) on the shared Studio host. */
export function registerSimpleModeDesktopStudio(host: StudioHost): () => void {
  return registerSimpleModeStudio(host, {
    hasSimpleTab: () => useTabs.getState().tabs.some((tab) => tab.kind === "studio" && isSimpleTabRef(tab.studioRef)),
    closeTab: (tabId) => useTabs.getState().closeTab(tabId),
  });
}
