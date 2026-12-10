import { createElement, type ComponentType } from "react";
import { STUDIO_RAIL_ICONS } from "../studio/icon-map.js";
import { registerCreateAction, registerSidebarPane, sidebarPanes } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { AppsSidebarPane, type AppsPaneSource } from "./AppsSidebarPane.js";
import { openMatrixStore, STORE_STUDIO_FLAG } from "./studio-registrations.js";

/** After New rabbit (order 100) in the New… menu's create group (L7.1: New project, New rabbit, New app). */
const NEW_APP_ORDER = 110;

/**
 * Registers the Apps pane on the Apps rail (both hosts call railPane.select("apps") on a rail click) and,
 * when the host can start one, New app in the New… menu, both behind the Store flag. Idempotent for HMR:
 * a second call returns a no-op.
 */
export function registerStoreAppsPane(host: StudioHost, source: AppsPaneSource): () => void {
  if (sidebarPanes.get("apps")) return () => undefined;
  const component: ComponentType = () => createElement(AppsSidebarPane, { source, onOpenStore: () => openMatrixStore(host) });
  const off = [registerSidebarPane({ id: "apps", railId: "apps", title: "Apps", flag: STORE_STUDIO_FLAG, component })];
  const newApp = source.newApp;
  if (newApp) {
    off.push(registerCreateAction({ id: "store.new-app", label: "New app", icon: STUDIO_RAIL_ICONS.apps, flag: STORE_STUDIO_FLAG, order: NEW_APP_ORDER, run: () => newApp() }));
  }
  return () => { for (const unregister of off) unregister(); };
}
