/**
 * `TeamSidebarGroupSlot` (spec 2789 R-05, program Q14): the Team sidebar group registry.
 * Other workstreams (WS-12 Discovery) register a section rendered between the Team nav and
 * the people sections; an entry whose owner flag is off is hidden, never disabled.
 */
import type { ComponentType } from "react";
import { createRegistry } from "../studio/registry/create-registry.js";

export interface TeamSidebarGroupProps {
  organizationId: string;
  organizationName: string;
}

export interface TeamSidebarGroup {
  id: string;
  /** Lower first. */
  order: number;
  flag?: string;
  component: ComponentType<TeamSidebarGroupProps>;
}

export const teamSidebarGroups = createRegistry<TeamSidebarGroup>("team-sidebar-groups", (a, b) => a.order - b.order);
export const registerTeamSidebarGroup = (group: TeamSidebarGroup) => teamSidebarGroups.register(group);
