import type { StudioHost } from "@matrix-os/ui/studio";
import { registerStoreStudioSurfaces } from "@matrix-os/ui/store";
import { WebStoreHost } from "./WebStoreHost";

/** WS-8 Studio registrations on Web: the Matrix Store tab and its ⌘K entries. */
export function registerStoreStudio(host: StudioHost): void {
  registerStoreStudioSurfaces(host, WebStoreHost);
}
