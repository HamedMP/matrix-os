import type { ComponentType } from "react";
import { LayoutGrid } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { STORE_COMMANDS, type StoreInitialView } from "./store-launch.js";
import { registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces, type StudioHost, type TabSurfaceProps } from "../studio/index.js";

export const MATRIX_STORE_BUILTIN_PATH = "__matrix-store__";
export const STORE_STUDIO_FLAG = "studio_v2_store";

/**
 * WS-8 Studio registrations shared by Web and Electron (R-UI-1, R-UI-3): the Store tab surface (the host
 * supplies its transport-bound component) and the ⌘K entries. Idempotent for HMR. The Store follows the
 * gateway it is connected to, so its tab ref names the local computer until the install target picker lands.
 */
export function registerStoreStudioSurfaces(host: StudioHost, component: ComponentType<TabSurfaceProps>): void {
  if (!tabSurfaces.get("matrix-store")) {
    // D68: the Store tab belongs to the Apps rail, so opening it (palette, link, restore) shows the Apps pane beside it.
    registerTabSurface({ id: "matrix-store", kind: "builtin", path: MATRIX_STORE_BUILTIN_PATH, flag: STORE_STUDIO_FLAG, title: "Matrix Store", icon: LayoutGrid, railId: "apps", component });
  }
  for (const command of STORE_COMMANDS) {
    if (studioCommands.get(command.id)) continue;
    registerStudioCommand({ id: command.id, title: command.title, group: "Matrix Store", keywords: command.keywords, flag: STORE_STUDIO_FLAG, run: () => openMatrixStore(host, command.view) });
  }
}

/** Opens (or focuses) the Store tab through the shared Studio host. */
export function openMatrixStore(host: StudioHost, view: StoreInitialView = "discover"): void {
  host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: MATRIX_STORE_BUILTIN_PATH, ...(view === "discover" ? {} : { params: { view } }) }, { title: "Matrix Store", focus: true });
}
