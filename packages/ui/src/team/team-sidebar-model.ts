/**
 * Team sidebar derivation (Studio/Sidebar `Variant=team`, 3189:150918; spec 2789 R-05).
 * Order: Overview, Board, Analytics; registered groups (WS-12 Discovery); one section per
 * team "<NAME> · <count>"; "Everyone else"; Handoffs; Customer orgs · FDE. Empty sections
 * are hidden, never shown with a zero. Each section renders at most SECTION_ROW_CAP rows so
 * a 2,000-person org keeps a bounded DOM.
 */
import type { OrganizationGroup, TeamMember } from "@matrix-os/contracts";

export const SECTION_ROW_CAP = 50;

export interface TeamSidebarRow { id: string; name: string; detail: string }
export interface TeamSidebarSection { id: string; title: string; count: number; rows: TeamSidebarRow[]; hiddenCount: number }
export interface TeamSidebarNavItem { id: "overview" | "board" | "analytics"; label: string; detail: string | null }

export interface TeamSidebarView {
  nav: TeamSidebarNavItem[];
  sections: TeamSidebarSection[];
  /** True when a search matched nobody; the pane says so instead of showing empty sections. */
  noMatches: boolean;
}

function roleDetail(member: TeamMember): string {
  return member.role === "org:admin" ? "Admin" : "Member";
}

function section(id: string, title: string, members: readonly TeamMember[]): TeamSidebarSection {
  return {
    id,
    title: `${title.toUpperCase()} · ${members.length.toLocaleString("en-US")}`,
    count: members.length,
    rows: members.slice(0, SECTION_ROW_CAP).map((member) => ({ id: member.actorId, name: member.displayName, detail: roleDetail(member) })),
    hiddenCount: Math.max(0, members.length - SECTION_ROW_CAP),
  };
}

export function deriveTeamSidebar(input: {
  members: readonly TeamMember[];
  memberCount: number;
  groups: readonly OrganizationGroup[];
  query: string;
  viewerIsAdmin: boolean;
  /** Open board items, or null when the board has no source yet (Board row hidden). */
  boardOpenCount: number | null;
  analyticsAvailable: boolean;
  customers?: readonly { organizationId: string; name: string; computerCount?: number }[];
}): TeamSidebarView {
  const needle = input.query.trim().toLowerCase();
  const matches = (member: TeamMember) => !needle || member.displayName.toLowerCase().includes(needle);
  const byId = new Map(input.members.map((member) => [member.actorId, member]));
  const grouped = new Set<string>();
  const sections: TeamSidebarSection[] = [];
  for (const group of [...input.groups].sort((a, b) => a.name.localeCompare(b.name))) {
    const members = group.memberActorIds.map((id) => byId.get(id)).filter((member): member is TeamMember => Boolean(member));
    for (const member of members) grouped.add(member.actorId);
    const visible = members.filter(matches);
    if (visible.length > 0) sections.push(section(`group:${group.groupId}`, group.name, visible));
  }
  const rest = input.members.filter((member) => !grouped.has(member.actorId) && matches(member));
  if (rest.length > 0) sections.push(section("everyone-else", input.groups.length > 0 ? "Everyone else" : "People", rest));
  if (!needle && input.customers && input.customers.length > 0) {
    sections.push({
      id: "customers",
      title: `CUSTOMER ORGS · FDE`,
      count: input.customers.length,
      rows: input.customers.slice(0, SECTION_ROW_CAP).map((customer) => ({
        id: customer.organizationId,
        name: customer.name,
        detail: customer.computerCount === undefined ? "" : `${customer.computerCount} ${customer.computerCount === 1 ? "computer" : "computers"}`,
      })),
      hiddenCount: Math.max(0, input.customers.length - SECTION_ROW_CAP),
    });
  }
  const nav: TeamSidebarNavItem[] = [{ id: "overview", label: "Overview", detail: input.memberCount.toLocaleString("en-US") }];
  if (input.boardOpenCount !== null) nav.push({ id: "board", label: "Board", detail: `${input.boardOpenCount} open` });
  if (input.viewerIsAdmin && input.analyticsAvailable) nav.push({ id: "analytics", label: "Analytics", detail: null });
  return { nav, sections, noMatches: Boolean(needle) && sections.length === 0 };
}
