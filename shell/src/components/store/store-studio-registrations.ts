import type { StudioHost } from "@matrix-os/ui/studio";
import { registerStoreAppsPane, registerStoreStudioSurfaces } from "@matrix-os/ui/store";
import { WebStoreHost } from "./WebStoreHost";
import { createWebAppsPaneSource } from "./web-apps-pane-source";

/** WS-8 Studio registrations on Web: the Matrix Store tab, its ⌘K entries and the Apps pane (79.1). */
export function registerStoreStudio(host: StudioHost): void {
  registerStoreStudioSurfaces(host, WebStoreHost);
  registerStoreAppsPane(host, createWebAppsPaneSource(host));
}
