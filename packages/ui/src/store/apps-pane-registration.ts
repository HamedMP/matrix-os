import { createElement, type ComponentType } from "react";
import { registerSidebarPane, sidebarPanes } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { AppsSidebarPane, type AppsPaneSource } from "./AppsSidebarPane.js";
import { openMatrixStore, STORE_STUDIO_FLAG } from "./studio-registrations.js";

/**
 * Registers the Apps pane on the Apps rail (both hosts call railPane.select("apps") on a rail click),
 * behind the Store flag. Idempotent for HMR: a second call returns a no-op.
 */
export function registerStoreAppsPane(host: StudioHost, source: AppsPaneSource): () => void {
  if (sidebarPanes.get("apps")) return () => undefined;
  const component: ComponentType = () => createElement(AppsSidebarPane, { source, onOpenStore: () => openMatrixStore(host) });
  return registerSidebarPane({ id: "apps", railId: "apps", title: "Apps", flag: STORE_STUDIO_FLAG, component });
}
