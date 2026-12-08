/**
 * WS-11 Studio mounts (spec 2789 R-05): the Team rail item (`Active=Team`,
 * 3088:39250) and the Team sidebar pane, with the Search row only in A1.
 *
 * swarm-stub: registerRailItem / registerSidebarPane / registerStudioCommand from WS-3
 * (`packages/ui/src/studio/registries/**`). The integrator calls
 * `registerTeamStudioSurfaces(registries)` with WS-3's real registries.
 */
import type { ComponentType } from "react";

export interface StudioRegistriesForTeam {
  registerRailItem(item: { id: "team"; label: string; icon: "users"; order: number; flag: string }): () => void;
  registerSidebarPane(pane: { id: "team"; railItemId: "team"; component: ComponentType }): () => void;
  registerStudioCommand?(command: { id: string; title: string; run(): void }): () => void;
}

export const TEAM_STUDIO_FLAG = "studio_v2_team_org";

export function registerTeamStudioSurfaces(registries: StudioRegistriesForTeam, options: {
  SidebarPane: ComponentType;
  openInvite?: () => void;
}): () => void {
  const disposers = [
    registries.registerRailItem({ id: "team", label: "Team", icon: "users", order: 30, flag: TEAM_STUDIO_FLAG }),
    registries.registerSidebarPane({ id: "team", railItemId: "team", component: options.SidebarPane }),
  ];
  if (options.openInvite && registries.registerStudioCommand) {
    disposers.push(registries.registerStudioCommand({ id: "team.invite", title: "Invite people", run: options.openInvite }));
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
