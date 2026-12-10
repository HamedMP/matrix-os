import type { ComponentType } from "react";
import { STUDIO_RAIL_ICONS } from "../studio/icon-map.js";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { registerCreateAction, registerRailItem, registerSidebarPane, registerStudioCommand, registerTabSurface, tabSurfaces, type TabSurfaceProps } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";

export const RABBITS_FLAG = "studio_v2_rabbits";
export const RABBITS_BUILTIN_PATH = "__rabbits__";
export const RABBITS_HATCH_PATH = "__rabbit-hatch__";

export type RabbitsStudioHost = StudioHost;

/**
 * Registers Rabbits into the Studio shell (WS-3 registries): the rail item in
 * its fixed slot, the sidebar pane and the ⌘K commands. Every entry carries the
 * workstream flag, so a flag-off build hides them. Returns one unregister.
 */
export function registerRabbitsStudio(host: RabbitsStudioHost, options: {
  /** The connected sidebar pane for this host (rabbits from its computers); omitted until the host has one. */
  pane?: ComponentType;
  /** The gallery tab surface for this host. */
  gallery?: ComponentType<TabSurfaceProps>;
  /** Hatch surface for hosts that key built-in windows by path. */
  hatch?: ComponentType<TabSurfaceProps>;
} = {}): () => void {
  // The gallery spans every computer, so its tab lives on the local computer's strip.
  const openGallery = () => host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: RABBITS_BUILTIN_PATH }, { title: "Rabbits", focus: true });
  // Path-keyed hosts need a separate path from the existing gallery. A new launch also reopens Hatch after its profile view.
  let hatchLaunch = 0;
  const newRabbit = () => host.openTab(options.hatch
    ? { kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: RABBITS_HATCH_PATH, params: { view: "hatch", hatchLaunch: String(++hatchLaunch) } }
    : { kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: RABBITS_BUILTIN_PATH, instance: "hatch", params: { view: "hatch" } },
  { title: "New rabbit", focus: true });
  const surfaceId = "builtin:__rabbits__";
  const hatchSurfaceId = `builtin:${RABBITS_HATCH_PATH}`;
  const off = [
    ...(options.gallery && !tabSurfaces.get(surfaceId)
      ? [registerTabSurface({ id: surfaceId, kind: "builtin", path: RABBITS_BUILTIN_PATH, title: "Rabbits", icon: STUDIO_RAIL_ICONS.rabbits, flag: RABBITS_FLAG, component: options.gallery })] : []),
    ...(options.hatch && !tabSurfaces.get(hatchSurfaceId)
      ? [registerTabSurface({ id: hatchSurfaceId, kind: "builtin", path: RABBITS_HATCH_PATH, title: "New rabbit", icon: STUDIO_RAIL_ICONS.rabbits, flag: RABBITS_FLAG, component: options.hatch })] : []),
    registerRailItem({ id: "rabbits", label: "Rabbits", icon: STUDIO_RAIL_ICONS.rabbits, onSelect: openGallery, flag: RABBITS_FLAG }),
    ...(options.pane ? [registerSidebarPane({ id: "rabbits", railId: "rabbits", title: "Rabbits", component: options.pane, flag: RABBITS_FLAG })] : []),
    registerStudioCommand({ id: "rabbits.open", title: "Open Rabbits", group: "Rabbits", icon: STUDIO_RAIL_ICONS.rabbits,
      keywords: ["rabbits", "agents", "gallery"], run: openGallery, flag: RABBITS_FLAG }),
    registerStudioCommand({ id: "rabbits.new", title: "New rabbit", group: "Rabbits", icon: STUDIO_RAIL_ICONS.rabbits,
      keywords: ["hatch", "create", "rabbit"], run: newRabbit, flag: RABBITS_FLAG }),
    registerCreateAction({ id: "rabbits.new", label: "New rabbit", icon: STUDIO_RAIL_ICONS.rabbits, run: newRabbit, flag: RABBITS_FLAG }),
  ];
  return () => { for (const unregister of off) unregister(); };
}

/** The view a Rabbits tab opens with, from its builtin params. */
export function rabbitsInitialView(ref: { kind: string; path?: string; params?: Record<string, string> }): "gallery" | "hatch" {
  return ref.kind === "builtin" && (ref.path === RABBITS_HATCH_PATH || ref.params?.view === "hatch") ? "hatch" : "gallery";
}
