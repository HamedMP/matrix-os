import { STUDIO_RAIL_ICONS } from "../icon-map.js";
import { railItems, registerRailItem } from "./registries.js";

/**
 * WS-3's own rail items (Studio, Apps, Files, More, Settings). Agents, Team, Rabbits, Brain and Schedules are
 * registered by their owners. Idempotent, so a host can call it from module scope under HMR.
 */
export function registerStudioBuiltins(): void {
  const builtins = [
    { id: "studio", label: "Studio", icon: STUDIO_RAIL_ICONS.studio, shortcut: "Ctrl+Meta+3" },
    { id: "apps", label: "Apps", icon: STUDIO_RAIL_ICONS.apps },
    // Offered under "Not pinned" in Customize the rail (Figma section 91) until the owner pins it.
    { id: "files", label: "Files", icon: STUDIO_RAIL_ICONS.files, defaultHidden: true },
    { id: "more", label: "More", icon: STUDIO_RAIL_ICONS.more },
    { id: "settings", label: "Settings", icon: STUDIO_RAIL_ICONS.settings, shortcut: "Mod+," },
  ];
  for (const item of builtins) if (!railItems.get(item.id)) registerRailItem(item);
}
