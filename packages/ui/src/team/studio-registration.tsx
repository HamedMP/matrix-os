/**
 * WS-11 Studio mounts (spec 2789 R-05; program interfaces D12/D13): the Team
 * rail item (`Active=Team`, 3088:39250), the Team sidebar pane, the Team tab
 * surface (`__team__` with `params.organizationId`) and ⌘K "Invite people".
 * Every entry carries `studio_v2_team_org`, so it is hidden while off.
 *
 * Each renderer exports `registerTeamStudio(host)` and binds its own client
 * and active organization through `registerTeamStudioWith`.
 */
import type { ComponentType } from "react";
import { UserPlus, Users } from "lucide-react";
import { registerRailItem, registerSidebarPane, registerStudioCommand, registerTabSurface, type TabSurfaceProps } from "../studio/registry/registries.js";
import type { TeamClient } from "./team-client.js";
import { TeamSettingsPanel } from "./TeamSettingsPanel.js";
import { TeamSidebar } from "./TeamSidebar.js";
import type { OrgMembershipEventSource } from "./useTeamRoster.js";

export const TEAM_STUDIO_FLAG = "studio_v2_team_org";
export const TEAM_TAB_PATH = "__team__";

/** swarm-stub: StudioHost from WS-3 (interfaces D13); bounded builtin params land with D12. */
export interface StudioHost {
  openTab(ref: { kind: "builtin"; path: string; params?: Record<string, string> } | Record<string, unknown>): void;
  openSettings(pageId: string): void;
}

export interface ActiveOrganization {
  organizationId: string;
  name: string;
}

export interface TeamStudioEnvironment {
  client: TeamClient;
  /** Hook: the organization the Team pane shows (null without one). */
  useActiveOrganization(): ActiveOrganization | null;
  /** Same value outside React, for rail and command handlers. */
  getActiveOrganization(): ActiveOrganization | null;
  /** Hook: whether invite links are on (`team_invite_links`). */
  useInviteLinksEnabled(): boolean;
  events?(organizationId: string): OrgMembershipEventSource;
  copyText?(text: string): void;
}

export function teamTabRef(organizationId: string) {
  return { kind: "builtin" as const, path: TEAM_TAB_PATH, params: { organizationId } };
}

function readOrganizationId(ref: TabSurfaceProps["ref"]): string | null {
  const params = (ref as { params?: Record<string, unknown> }).params;
  const value = params?.organizationId;
  return typeof value === "string" && /^org_[A-Za-z0-9]{5,123}$/.test(value) ? value : null;
}

export function registerTeamStudioWith(host: StudioHost, environment: TeamStudioEnvironment): () => void {
  const openTeam = () => {
    const organization = environment.getActiveOrganization();
    if (organization) host.openTab(teamTabRef(organization.organizationId));
    else host.openSettings("organization");
  };

  const SidebarPane: ComponentType = () => {
    const organization = environment.useActiveOrganization();
    if (!organization) return null;
    return (
      <TeamSidebar
        client={environment.client}
        organizationId={organization.organizationId}
        onOpenOverview={() => host.openTab(teamTabRef(organization.organizationId))}
        {...(environment.events ? { events: environment.events(organization.organizationId) } : {})}
      />
    );
  };

  const TeamTab: ComponentType<TabSurfaceProps> = ({ ref }) => {
    const active = environment.useActiveOrganization();
    const linksEnabled = environment.useInviteLinksEnabled();
    const organizationId = readOrganizationId(ref) ?? active?.organizationId ?? null;
    if (!organizationId) return null;
    return (
      <TeamSettingsPanel
        client={environment.client}
        organizationId={organizationId}
        organizationName={active?.organizationId === organizationId ? active.name : "your organization"}
        linksEnabled={linksEnabled}
        {...(environment.events ? { events: environment.events(organizationId) } : {})}
        {...(environment.copyText ? { onCopy: environment.copyText } : {})}
      />
    );
  };

  const disposers = [
    registerRailItem({ id: "team", label: "Team", icon: Users, flag: TEAM_STUDIO_FLAG, onSelect: openTeam }),
    registerSidebarPane({ id: "team", railId: "team", title: "Team", component: SidebarPane, flag: TEAM_STUDIO_FLAG }),
    // swarm-stub: `__team__` is valid once D12 opens STUDIO_BUILTIN_PATHS to any `__[a-z0-9-]+__`.
    registerTabSurface({ id: "builtin:__team__", kind: "builtin", path: TEAM_TAB_PATH as never, component: TeamTab, flag: TEAM_STUDIO_FLAG }),
    registerStudioCommand({ id: "team.open", title: "Open Team", group: "Team", icon: Users, keywords: ["team", "people", "members"], flag: TEAM_STUDIO_FLAG, run: openTeam }),
    registerStudioCommand({ id: "team.invite", title: "Invite people", group: "Team", icon: UserPlus, keywords: ["invite", "member", "organization"], flag: TEAM_STUDIO_FLAG, run: () => host.openSettings("organization") }),
  ];
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
