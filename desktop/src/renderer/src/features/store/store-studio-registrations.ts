import type { StudioHost } from "@matrix-os/ui/studio";
import { registerStoreAppsPane, registerStoreStudioSurfaces } from "@matrix-os/ui/store";
import ElectronStoreHost from "./ElectronStoreHost";
import { electronAppsPaneSource } from "./electron-apps-pane-source";

/** WS-8 Studio registrations on Electron Desktop: the Matrix Store tab, its ⌘K entries and the Apps pane (79.1). */
export function registerStoreStudio(host: StudioHost): void {
  registerStoreStudioSurfaces(host, ElectronStoreHost);
  registerStoreAppsPane(host, electronAppsPaneSource);
}
