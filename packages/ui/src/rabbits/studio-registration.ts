import type { ComponentType } from "react";
import { STUDIO_RAIL_ICONS } from "../studio/icon-map.js";
import { registerRailItem, registerSidebarPane, registerStudioCommand } from "../studio/registry/registries.js";

export const RABBITS_FLAG = "studio_v2_rabbits";

/**
 * Registers Rabbits into the Studio shell (WS-3 registries): the rail item in
 * its fixed slot, the sidebar pane and the ⌘K commands. Every entry carries the
 * workstream flag, so a flag-off build hides them. Returns one unregister.
 */
export function registerRabbitsStudio(options: {
  /** Opens the gallery tab (host-specific until WS-3 adds the `__rabbits__` builtin tab kind). */
  openGallery: () => void;
  /** The connected sidebar pane for this host (rabbits from its computers). */
  pane: ComponentType;
  /** Opens Hatch; omitted until A4 ships. */
  newRabbit?: () => void;
}): () => void {
  const off = [
    registerRailItem({ id: "rabbits", label: "Rabbits", icon: STUDIO_RAIL_ICONS.rabbits, onSelect: options.openGallery, flag: RABBITS_FLAG }),
    registerSidebarPane({ id: "rabbits", railId: "rabbits", title: "Rabbits", component: options.pane, flag: RABBITS_FLAG }),
    registerStudioCommand({ id: "rabbits.open", title: "Open Rabbits", group: "Rabbits", icon: STUDIO_RAIL_ICONS.rabbits,
      keywords: ["rabbits", "agents", "gallery"], run: options.openGallery, flag: RABBITS_FLAG }),
    ...(options.newRabbit ? [registerStudioCommand({ id: "rabbits.new", title: "New rabbit", group: "Rabbits", icon: STUDIO_RAIL_ICONS.rabbits,
      keywords: ["hatch", "create", "rabbit"], run: options.newRabbit, flag: RABBITS_FLAG })] : []),
  ];
  return () => { for (const unregister of off) unregister(); };
}
