"use client";

import { createContext, useContext } from "react";
import { registerTabSurface, STUDIO_RAIL_ICONS, tabSurfaces, type LauncherApp, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { useWindowManager } from "@/hooks/useWindowManager";
import { routeAppBridgeLaunch } from "@/lib/builtin-apps";
import { WebAppsPage } from "./WebAppsPage";

/** Figma 3b.8 `3037:3129`: Apps is an ordinary Studio tab on Web, as on Electron (`{ kind: "apps" }`). */
export const WEB_APPS_PATH = "__apps__";
export const WEB_APPS_TITLE = "Apps";

export interface WebAppsActions {
  /** Opens a picked app as its own tab; the Apps tab stays open. */
  openApp: (app: LauncherApp) => void;
  /** "Build an app" (Figma 3b.8): opens Chat. */
  build: () => void;
}

/** Web Studio hands the Apps tab its actions; registered surfaces only receive tab props. */
export const WebAppsActionsContext = createContext<WebAppsActions | null>(null);

/** Outside Web Studio (an Apps window shared into Web Desktop or Web Canvas): open through the window manager. */
const windowManagerActions: WebAppsActions = {
  openApp: (app) => routeAppBridgeLaunch(app.name, app.path, (name, path) => useWindowManager.getState().openWindow(name, path, 0)),
  build: () => useWindowManager.getState().openWindow("Chat", "__chat__", 0),
};

function AppsGrid() {
  const actions = useContext(WebAppsActionsContext) ?? windowManagerActions;
  return <WebAppsPage onOpen={actions.openApp} onBuild={actions.build} />;
}

/** The Apps tab body: the launcher grid with no "Back to app" bar. */
export function WebAppsTab(_props: TabSurfaceProps) {
  return <AppsGrid />;
}

/** The same grid in a Web Desktop / Web Canvas window, so a shared `__apps__` window never reaches AppViewer. */
export function WebAppsWindow() {
  return <AppsGrid />;
}

/** Registers the Apps tab on the Apps rail (D68): activating it selects the Apps rail and its sidebar pane. */
export function registerWebAppsTab(): void {
  if (tabSurfaces.get("builtin:__apps__")) return;
  registerTabSurface({ id: "builtin:__apps__", kind: "builtin", path: WEB_APPS_PATH, title: WEB_APPS_TITLE, icon: STUDIO_RAIL_ICONS.apps, railId: "apps", component: WebAppsTab });
}
