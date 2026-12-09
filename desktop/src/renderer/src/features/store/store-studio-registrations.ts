import type { StudioHost } from "@matrix-os/ui/studio";
import { registerStoreStudioSurfaces } from "@matrix-os/ui/store";
import ElectronStoreHost from "./ElectronStoreHost";

/** WS-8 Studio registrations on Electron Desktop: the Matrix Store tab and its ⌘K entries. */
export function registerStoreStudio(host: StudioHost): void {
  registerStoreStudioSurfaces(host, ElectronStoreHost);
}
