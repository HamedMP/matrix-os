import type { ComponentType } from "react";
import { STUDIO_RAIL_ICONS } from "../studio/icon-map.js";
import { registerRailItem, registerSidebarPane, registerStudioCommand } from "../studio/registry/registries.js";

export const RABBITS_FLAG = "studio_v2_rabbits";
export const RABBITS_BUILTIN_PATH = "__rabbits__";

// swarm-stub: StudioHost from WS-3's startup host (D12/D13); replace with the real type when its sha lands.
export interface RabbitsStudioHost {
  openTab(ref: { kind: "builtin"; path: string; params?: Record<string, string> }): void;
  openSettings(pageId: string): void;
}

/**
 * Registers Rabbits into the Studio shell (WS-3 registries): the rail item in
 * its fixed slot, the sidebar pane and the ⌘K commands. Every entry carries the
 * workstream flag, so a flag-off build hides them. Returns one unregister.
 */
export function registerRabbitsStudio(host: RabbitsStudioHost, options: {
  /** The connected sidebar pane for this host (rabbits from its computers); omitted until the host has one. */
  pane?: ComponentType;
  /** Opens Hatch; omitted until A4 ships. */
  newRabbit?: () => void;
} = {}): () => void {
  const openGallery = () => host.openTab({ kind: "builtin", path: RABBITS_BUILTIN_PATH });
  const off = [
    registerRailItem({ id: "rabbits", label: "Rabbits", icon: STUDIO_RAIL_ICONS.rabbits, onSelect: openGallery, flag: RABBITS_FLAG }),
    ...(options.pane ? [registerSidebarPane({ id: "rabbits", railId: "rabbits", title: "Rabbits", component: options.pane, flag: RABBITS_FLAG })] : []),
    registerStudioCommand({ id: "rabbits.open", title: "Open Rabbits", group: "Rabbits", icon: STUDIO_RAIL_ICONS.rabbits,
      keywords: ["rabbits", "agents", "gallery"], run: openGallery, flag: RABBITS_FLAG }),
    ...(options.newRabbit ? [registerStudioCommand({ id: "rabbits.new", title: "New rabbit", group: "Rabbits", icon: STUDIO_RAIL_ICONS.rabbits,
      keywords: ["hatch", "create", "rabbit"], run: options.newRabbit, flag: RABBITS_FLAG })] : []),
  ];
  return () => { for (const unregister of off) unregister(); };
}
