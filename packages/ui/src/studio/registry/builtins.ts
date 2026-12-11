import { Folder, Palette } from "lucide-react";
import { STUDIO_RAIL_ICONS } from "../icon-map.js";
import { computerIdentityStore } from "../computers/computer-identity-store.js";
import { railItems, registerRailItem, registerSidebarRowMenu, registerTabSurface, sidebarRowMenus, tabSurfaces } from "./registries.js";
import { openStudioInbox, registerStudioInboxSurface } from "../shell/StudioInbox.js";
import { registerStudioScopePageSurfaces } from "../shell/scope-page-register.js";
import { registerFolderPageSurface } from "../folder-page/folder-page-surface.js";
import { StudioProjectPageSurface } from "../project-page/StudioProjectPage.js";
import { STUDIO_PROJECT_PAGE_PATH } from "../project-page/project-page-host.js";
import { registerStudioSharedSurface } from "../shell/shared-register.js";
import { registerFolderShareRowMenu } from "../shell/folder-share-menu.js";

/**
 * WS-3's own rail items (Studio, Apps, Files, Inbox, More, Settings). Agents, Team, Rabbits, Brain and Schedules are
 * registered by their owners. Idempotent, so a host can call it from module scope under HMR.
 */
export function registerStudioBuiltins(): void {
  const builtins = [
    { id: "studio", label: "Studio", icon: STUDIO_RAIL_ICONS.studio, shortcut: "Ctrl+Meta+3" },
    { id: "apps", label: "Apps", icon: STUDIO_RAIL_ICONS.apps },
    // Offered under "Not pinned" in Customize the rail (Figma section 91) until the owner pins it.
    { id: "files", label: "Files", icon: STUDIO_RAIL_ICONS.files, defaultHidden: true },
    // Sidebar slice 1c (fid-shell): the cross-computer Inbox tab, the same `__inbox__` the sidebar's Inbox row opens.
    { id: "inbox", label: "Inbox", icon: STUDIO_RAIL_ICONS.inbox, defaultHidden: true, onSelect: openStudioInbox },
    { id: "more", label: "More", icon: STUDIO_RAIL_ICONS.more },
    { id: "settings", label: "Settings", icon: STUDIO_RAIL_ICONS.settings, shortcut: "Mod+," },
  ];
  for (const item of builtins) if (!railItems.get(item.id)) registerRailItem(item);
  // Figma section 89: a computer row's menu opens its Icon and color picker (both hosts; This Mac needs a device key).
  if (!sidebarRowMenus.get("computer.identity")) {
    registerSidebarRowMenu({
      id: "computer.identity", rowKinds: ["computer"], group: "edit", label: "Icon and color…", icon: Palette,
      when: (ctx) => computerIdentityStore.editable(ctx.id),
      run: (ctx) => computerIdentityStore.open(ctx.id),
    });
  }
  // Sidebar slice 1c (Figma 97.9): the Inbox tab (`__inbox__`) on both hosts; its data comes from StudioInboxContext.
  registerStudioInboxSurface();
  // Sidebar slice 5 (Figma 97.3, 97.5): the space and computer pages a group header's ↗ opens (`__space__`, `__computer__`).
  registerStudioScopePageSurfaces();
  // Folder page (Figma 99.1, `__folder__` with params.path): its data comes from StudioFolderPageContext.
  registerFolderPageSurface();
  const projectSurfaceId = `builtin:${STUDIO_PROJECT_PAGE_PATH}`;
  if (!tabSurfaces.get(projectSurfaceId)) {
    registerTabSurface({ id: projectSurfaceId, kind: "builtin", path: STUDIO_PROJECT_PAGE_PATH, title: "Project", icon: Folder, component: StudioProjectPageSurface });
  }
  // Spec 2789 §19: a shared item (`{ kind: "shared" }`, Team rail); hosts re-authorize it through StudioSharedContext.
  registerStudioSharedSurface();
  // ENG-767: Share… on folder and project group rows (team sharing AND folder share).
  registerFolderShareRowMenu();
}
