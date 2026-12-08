import type { ComponentType } from "react";
import { Sparkles } from "lucide-react";
import { DiscoveryViewSchema, type DiscoveryView } from "@matrix-os/contracts/discovery";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { registerSidebarPane, registerStudioCommand, registerTabSurface, sidebarPanes, studioCommands, tabSurfaces, type StudioHost, type TabSurfaceProps } from "../studio/registry/index.js";

export const DISCOVER_BUILTIN_PATH = "__discover__";
export const DISCOVER_FLAG = "studio_v2_discover";
/** Discover lives on the company computer; until WS-11's OrgComputerRef, the primary Matrix computer. */
export const DISCOVER_COMPUTER_ID = "computer:primary";

export function discoverTabRef(view?: DiscoveryView): StudioTabRef {
  return { kind: "builtin", computerId: DISCOVER_COMPUTER_ID, path: DISCOVER_BUILTIN_PATH, ...(view && view !== "programmes" ? { params: { view } } : {}) } as StudioTabRef;
}

/** The view a Discover tab opens on, from its ref params (unknown values fall back to home). */
export function discoverViewFromRef(ref: StudioTabRef): DiscoveryView {
  const params = "params" in ref ? (ref.params as Record<string, string> | undefined) : undefined;
  const parsed = DiscoveryViewSchema.safeParse(params?.view);
  return parsed.success ? parsed.data : "programmes";
}

/**
 * Registers Discover with Studio (spec 2790 R41, R42; program D12/D13): the
 * `__discover__` tab surface, "Open Discover" in ⌘K, and the Discovery group as
 * a Team-rail sidebar pane. Every entry carries `studio_v2_discover`, so it is
 * hidden (never disabled) while the flag is off. Idempotent.
 */
export function registerDiscoveryStudio(host: StudioHost, components: { surface: ComponentType<TabSurfaceProps>; sidebar: ComponentType }): void {
  if (!tabSurfaces.get(`builtin:${DISCOVER_BUILTIN_PATH}`)) {
    registerTabSurface({ id: `builtin:${DISCOVER_BUILTIN_PATH}`, kind: "builtin", path: DISCOVER_BUILTIN_PATH, title: "Discover", icon: Sparkles, flag: DISCOVER_FLAG, component: components.surface });
  }
  if (!studioCommands.get("discover.open")) {
    registerStudioCommand({ id: "discover.open", title: "Open Discover", group: "Discover", icon: Sparkles, flag: DISCOVER_FLAG, keywords: ["discovery", "interviews", "automate", "opportunities", "sop"], run: () => host.openTab(discoverTabRef(), { title: "Discover" }) });
  }
  if (!studioCommands.get("discover.interviews")) {
    registerStudioCommand({ id: "discover.interviews", title: "Discover: Interviews", group: "Discover", flag: DISCOVER_FLAG, keywords: ["new interview"], run: () => host.openTab(discoverTabRef("interviews"), { title: "Discover" }) });
  }
  if (!sidebarPanes.get("discovery")) {
    registerSidebarPane({ id: "discovery", railId: "team", title: "Discovery", flag: DISCOVER_FLAG, component: components.sidebar });
  }
}

/**
 * swarm-stub: TeamSidebarGroupSlot from WS-11 (`@matrix-os/ui/team`, e7d416dd61). Same shape as
 * `TeamSidebarGroup`; once WS-11 is on main the hosts call
 * `registerTeamSidebarGroup(discoveryTeamSidebarGroup(component))` and drop the Studio pane above.
 */
export interface DiscoveryTeamSidebarGroup {
  id: string;
  order: number;
  flag?: string;
  component: ComponentType<{ organizationId: string }>;
}

export function discoveryTeamSidebarGroup(component: ComponentType<{ organizationId: string }>): DiscoveryTeamSidebarGroup {
  return { id: "discovery", order: 30, flag: DISCOVER_FLAG, component };
}
