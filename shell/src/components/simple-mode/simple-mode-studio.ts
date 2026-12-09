import { registerSimpleModeStudio, SIMPLE_PATHS } from "@matrix-os/ui/simple-mode";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useWindowManager } from "@/hooks/useWindowManager";

const SIMPLE_TAB_PATHS: readonly string[] = Object.values(SIMPLE_PATHS);

/** Web Desktop / Web Canvas: Simple mode (Figma 52) and Studio Schedules / Tasks (3e); Studio tabs are windows here. */
export function registerSimpleModeWebStudio(host: StudioHost): () => void {
  return registerSimpleModeStudio(host, {
    hasSimpleTab: () => useWindowManager.getState().windows.some((win) => SIMPLE_TAB_PATHS.includes(win.path)),
    closeTab: (tabId) => useWindowManager.getState().closeWindow(tabId),
  });
}
