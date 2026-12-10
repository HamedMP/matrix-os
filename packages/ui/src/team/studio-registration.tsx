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
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { ChartNoAxesColumnIncreasing, LayoutGrid, Link2, Server, UserPlus, Users } from "lucide-react";
import { Button } from "../Button.js";
import { FleetProvisionSurface, FleetViewSurface, PayerSettingsSurface } from "../fleet/FleetProvisionSurface.js";
import { registerShareLinkSource, type ShareLinkSource } from "../share/share-link-sources.js";
import { createInviteLinkShareSource } from "./invite-link-source.js";
import { SharedLinksSettings } from "./SharedLinksSettings.js";
import { registerRailItem, registerSidebarPane, registerStudioCommand, registerTabSurface, type TabSurfaceProps } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { OrganizationEmptyState } from "../settings/organization/OrganizationEmptyState.js";
import { OrgAnalyticsGallery } from "./OrgAnalyticsGallery.js";
import type { TeamClient } from "./team-client.js";
import { registerFactoryPreviews } from "./factory/register-previews.js";
import { TeamBoardGallery } from "./assignment/TeamBoardGallery.js";
import { TeamEmployeePanel, type TeamEmployeeRecordComputer } from "./TeamEmployeePanel.js";
import { TeamSettingsPanel } from "./TeamSettingsPanel.js";
import { registerTeamSharingPreviews } from "./register-sharing-previews.js";
import { TeamSidebar } from "./TeamSidebar.js";
import type { TeamShareDirectory, TeamSharedLocator } from "./TeamSharedWithMe.js";
import type { OrgMembershipEventSource } from "./useTeamRoster.js";

export const TEAM_STUDIO_FLAG = "studio_v2_team_org";
export const TEAM_SHARING_FLAG = "studio_v2_team_sharing";
export const TEAM_TAB_PATH = "__team__";
export const SHARED_LINKS_TAB_PATH = "__shared-links__";
export const FLEET_PROVISION_TAB_PATH = "__fleet-provision__";
export const FLEET_TAB_PATH = "__fleet__";
export const FLEET_PAYER_TAB_PATH = "__fleet-payer__";
const TEAM_BOARD_PREVIEW_PATH = "__team-board-preview__";
const TEAM_ANALYTICS_PREVIEW_PATH = "__team-analytics-preview__";

const useNoOwnerShareLinkSource = (): ShareLinkSource | null => null;

/** Settings › Shared links (18.14). The host supplies the owner session when available. */
export function sharedLinksSettingsPage(client: TeamClient, useOwnerShareLinkSource = useNoOwnerShareLinkSource) {
  function SharedLinksPage() {
    return <SharedLinksSettings client={client} ownerSource={useOwnerShareLinkSource()} />;
  }
  return {
    id: "shared-links",
    group: "workspace" as const,
    label: "Shared links",
    icon: Link2,
    flag: TEAM_STUDIO_FLAG,
    keywords: ["links", "share", "revoke", "expire"],
    load: async () => SharedLinksPage,
  };
}

export interface ActiveOrganization {
  organizationId: string;
  name: string;
}

export interface TeamStudioEnvironment {
  developmentPreviews?: boolean;
  client: TeamClient;
  useOwnerShareLinkSource?(): ShareLinkSource | null;
  /** Hook: the organization the Team pane shows (null without one). */
  useActiveOrganization(): ActiveOrganization | null;
  /** Same value outside React, for rail and command handlers. */
  getActiveOrganization(): ActiveOrganization | null;
  /** Hook: whether invite links are on (`team_invite_links`). */
  useInviteLinksEnabled(): boolean;
  useEmployeeRecordComputer?(organizationId: string | null): TeamEmployeeRecordComputer | null;
  useSidebarFlagLookup?(): (flag: string) => boolean;
  useSharedDirectory?(organizationId: string | null): TeamShareDirectory | null;
  openShared?(locator: TeamSharedLocator): void;
  events?(organizationId: string): OrgMembershipEventSource;
  copyText?(text: string): void;
}

/** Team is platform data, not a computer's: its tab lives on the local Studio. */
export function teamTabRef(organizationId?: string) {
  return { kind: "builtin" as const, computerId: STUDIO_LOCAL_COMPUTER_ID, path: TEAM_TAB_PATH,
    ...(organizationId ? { params: { organizationId } } : {}) };
}

function readOrganizationId(ref: TabSurfaceProps["tabRef"]): string | null {
  const value = ref.kind === "builtin" ? ref.params?.organizationId : undefined;
  return typeof value === "string" && /^org_[A-Za-z0-9]{5,123}$/.test(value) ? value : null;
}

export function registerTeamStudioWith(host: StudioHost, environment: TeamStudioEnvironment): () => void {
  const useSidebarFlagLookup = environment.useSidebarFlagLookup ?? (() => undefined);
  const useEmployeeRecordComputer = environment.useEmployeeRecordComputer ?? (() => null);
  const useSharedDirectory = environment.useSharedDirectory ?? (() => null);
  const openTeam = () => {
    host.openTab(teamTabRef(environment.getActiveOrganization()?.organizationId), { title: "Team" });
  };
  // A named factory-scope handler: React Compiler 1.0 hoists an inline `() => host.openSettings(...)` inside the nested
  // TeamTab to module scope, where `host` is undefined, so Choose organization threw in the Next build.
  const openOrganizationSettings = () => host.openSettings("organization");
  const openInvites = () => {
    if (environment.getActiveOrganization()) openOrganizationSettings();
    else openTeam();
  };

  const SidebarPane: ComponentType = () => {
    const organization = environment.useActiveOrganization();
    const isFlagOn = useSidebarFlagLookup();
    const { openShared } = environment;
    const sharingOrganizationId = openShared && isFlagOn?.(TEAM_SHARING_FLAG) ? organization?.organizationId ?? null : null;
    const directory = useSharedDirectory(sharingOrganizationId);
    if (!organization) {
      return <Button type="button" className="team-personal-overview" tone="studio" variant="ghost" size="sm" onClick={openTeam}>Overview</Button>;
    }
    return (
      <TeamSidebar
        key={organization.organizationId}
        {...(isFlagOn ? { isFlagOn } : {})}
        client={environment.client}
        organizationId={organization.organizationId}
        organizationName={organization.name}
        onOpenOverview={() => host.openTab(teamTabRef(organization.organizationId), { title: "Team" })}
        {...(environment.events ? { events: environment.events(organization.organizationId) } : {})}
        {...(sharingOrganizationId && directory && openShared ? { shared: { directory, onOpen: openShared } } : {})}
      />
    );
  };

  const TeamTab: ComponentType<TabSurfaceProps> = () => {
    const active = environment.useActiveOrganization();
    const linksEnabled = environment.useInviteLinksEnabled();
    const organizationId = active?.organizationId ?? null;
    const enabled = useSidebarFlagLookup()?.("studio_v2_rabbits") === true;
    const source = useEmployeeRecordComputer(enabled ? organizationId : null);
    if (!organizationId) return <OrganizationEmptyState
      actions={<Button tone="studio" size="sm" onClick={openOrganizationSettings}>Choose organization</Button>} />;
    return (
      <TeamSettingsPanel studio key={organizationId}
        employeePanel={enabled && source?.organizationId === organizationId ? <TeamEmployeePanel key={JSON.stringify([organizationId, source.slot, source.sessionKey])} source={source} {...(environment.events ? { events: environment.events(organizationId) } : {})} /> : null}
        client={environment.client}
        organizationId={organizationId}
        organizationName={active?.organizationId === organizationId ? active.name : "your organization"}
        linksEnabled={linksEnabled}
        {...(environment.events ? { events: environment.events(organizationId) } : {})}
        {...(environment.copyText ? { onCopy: environment.copyText } : {})}
      />
    );
  };

  const useOwnerShareLinkSource = environment.useOwnerShareLinkSource ?? useNoOwnerShareLinkSource;
  const SharedLinksTab: ComponentType<TabSurfaceProps> = () => <SharedLinksSettings client={environment.client} ownerSource={useOwnerShareLinkSource()} />;
  const FleetTab: ComponentType<TabSurfaceProps> = ({ tabRef }) => {
    const active = environment.useActiveOrganization();
    const organizationId = readOrganizationId(tabRef) ?? active?.organizationId ?? null;
    if (!organizationId) return <p style={{ padding: 24 }}>Switch to the customer organization first.</p>;
    return <FleetProvisionSurface client={environment.client} organizationId={organizationId} />;
  };
  const openForActiveOrg = (path: string) => {
    const organization = environment.getActiveOrganization();
    if (organization) host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path, params: { organizationId: organization.organizationId } });
    else host.openSettings("organization");
  };
  const FleetViewTab: ComponentType<TabSurfaceProps> = ({ tabRef }) => {
    const active = environment.useActiveOrganization();
    const organizationId = readOrganizationId(tabRef) ?? active?.organizationId ?? null;
    if (!organizationId) return <p style={{ padding: 24 }}>Switch to the customer organization first.</p>;
    return <FleetViewSurface client={environment.client} organizationId={organizationId}
      onProvision={() => host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: FLEET_PROVISION_TAB_PATH, params: { organizationId } })} />;
  };
  const PayerTab: ComponentType<TabSurfaceProps> = ({ tabRef }) => {
    const active = environment.useActiveOrganization();
    const organizationId = readOrganizationId(tabRef) ?? active?.organizationId ?? null;
    if (!organizationId) return <p style={{ padding: 24 }}>Switch to the customer organization first.</p>;
    return <PayerSettingsSurface client={environment.client} organizationId={organizationId} />;
  };
  const disposers = [
    ...(environment.developmentPreviews ? registerFactoryPreviews(host, TEAM_STUDIO_FLAG) : []),
    ...(environment.developmentPreviews ? registerTeamSharingPreviews(host, TEAM_SHARING_FLAG) : []),
    ...(environment.developmentPreviews ? [
      registerTabSurface({ id: `builtin:${TEAM_BOARD_PREVIEW_PATH}`, kind: "builtin", path: TEAM_BOARD_PREVIEW_PATH,
        title: "Board · matrix-os", icon: LayoutGrid, railId: "team", component: TeamBoardGallery, flag: TEAM_STUDIO_FLAG }),
      registerStudioCommand({ id: "team.board.preview", group: "Team", title: "Preview Team board", keywords: ["tickets", "assignment"],
        icon: LayoutGrid, flag: TEAM_STUDIO_FLAG,
        run: () => host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: TEAM_BOARD_PREVIEW_PATH }, { title: "Board · matrix-os" }) }),
      registerTabSurface({ id: `builtin:${TEAM_ANALYTICS_PREVIEW_PATH}`, kind: "builtin", path: TEAM_ANALYTICS_PREVIEW_PATH,
        title: "Org analytics", icon: ChartNoAxesColumnIncreasing, railId: "team", component: OrgAnalyticsGallery, flag: TEAM_STUDIO_FLAG }),
      registerStudioCommand({ id: "team.analytics.preview", group: "Team", title: "Preview organization analytics", keywords: ["usage", "ROI", "adoption"],
        icon: ChartNoAxesColumnIncreasing, flag: TEAM_STUDIO_FLAG,
        run: () => host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: TEAM_ANALYTICS_PREVIEW_PATH }, { title: "Org analytics" }) }),
    ] : []),
    registerTabSurface({ id: "builtin:__fleet-payer__", kind: "builtin", path: FLEET_PAYER_TAB_PATH, title: "Who pays", icon: Server, component: PayerTab, flag: "fde_fleets" }),
    registerStudioCommand({ id: "fleet.payer", title: "Who pays for this customer", group: "Team", icon: Server, keywords: ["billing", "payer", "fde", "invoice"], flag: "fde_fleets",
      run: () => openForActiveOrg(FLEET_PAYER_TAB_PATH) }),
    registerTabSurface({ id: "builtin:__fleet__", kind: "builtin", path: FLEET_TAB_PATH, title: "Fleet", icon: Server, component: FleetViewTab, flag: "fde_fleets" }),
    registerStudioCommand({ id: "fleet.open", title: "Open fleet", group: "Team", icon: Server, keywords: ["fleet", "fde", "computers", "health"], flag: "fde_fleets", run: () => openForActiveOrg(FLEET_TAB_PATH) }),
    registerTabSurface({ id: "builtin:__fleet-provision__", kind: "builtin", path: FLEET_PROVISION_TAB_PATH, title: "Provision computers", icon: Server, component: FleetTab, flag: "fde_fleets" }),
    registerStudioCommand({ id: "fleet.provision", title: "Provision computers", group: "Team", icon: Server, keywords: ["fleet", "fde", "computers", "provision"], flag: "fde_fleets",
      run: () => openForActiveOrg(FLEET_PROVISION_TAB_PATH) }),
    registerShareLinkSource(createInviteLinkShareSource({ client: environment.client, getOrganizationId: () => environment.getActiveOrganization()?.organizationId ?? null })),
    registerTabSurface({ id: "builtin:__shared-links__", kind: "builtin", path: SHARED_LINKS_TAB_PATH, title: "Shared links", icon: Link2, component: SharedLinksTab, flag: TEAM_STUDIO_FLAG }),
    registerStudioCommand({ id: "sharing.links", title: "Shared links", group: "Team", icon: Link2, keywords: ["share", "links", "revoke"], flag: TEAM_STUDIO_FLAG,
      run: () => host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: SHARED_LINKS_TAB_PATH }) }),
    registerRailItem({ id: "team", label: "Team", icon: Users, flag: TEAM_STUDIO_FLAG, onSelect: openTeam }),
    registerSidebarPane({ id: "team", railId: "team", title: "Team", component: SidebarPane, flag: TEAM_STUDIO_FLAG }),
    registerTabSurface({ id: "builtin:__team__", kind: "builtin", path: TEAM_TAB_PATH, title: "Team", icon: Users, component: TeamTab, flag: TEAM_STUDIO_FLAG }),
    registerStudioCommand({ id: "team.open", title: "Open Team", group: "Team", icon: Users, keywords: ["team", "people", "members"], flag: TEAM_STUDIO_FLAG, run: openTeam }),
    registerStudioCommand({ id: "team.invite", title: "Invite people", group: "Team", icon: UserPlus, keywords: ["invite", "member", "organization"], flag: TEAM_STUDIO_FLAG, run: openInvites }),
  ];
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
