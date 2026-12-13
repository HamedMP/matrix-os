import { Folder } from "lucide-react";
import { STUDIO_RAIL_ICONS } from "../icon-map.js";
import { STUDIO_PROJECT_PAGE_PATH } from "../project-page/project-page-host.js";
import { StudioProjectPageSurface } from "../project-page/StudioProjectPage.js";
import { railItems, registerRailItem, registerTabSurface, tabSurfaces } from "./registries.js";

/**
 * WS-3's own rail items (Studio, Apps, More, Settings). Agents, Team, Rabbits, Brain and Schedules are
 * registered by their owners. Idempotent, so a host can call it from module scope under HMR.
 */
export function registerStudioBuiltins(): void {
  const builtins = [
    { id: "studio", label: "Studio", icon: STUDIO_RAIL_ICONS.studio, shortcut: "Ctrl+Meta+3" },
    { id: "apps", label: "Apps", icon: STUDIO_RAIL_ICONS.apps },
    { id: "more", label: "More", icon: STUDIO_RAIL_ICONS.more },
    { id: "settings", label: "Settings", icon: STUDIO_RAIL_ICONS.settings, shortcut: "Mod+," },
  ];
  for (const item of builtins) if (!railItems.get(item.id)) registerRailItem(item);

  const projectSurfaceId = `builtin:${STUDIO_PROJECT_PAGE_PATH}`;
  if (!tabSurfaces.get(projectSurfaceId)) {
    registerTabSurface({ id: projectSurfaceId, kind: "builtin", path: STUDIO_PROJECT_PAGE_PATH,
      title: "Project", icon: Folder, component: StudioProjectPageSurface });
  }
}
