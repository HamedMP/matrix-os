import { useEffect, useMemo, useState } from "react";
import type { OrganizationGroup } from "@matrix-os/contracts";
import { useRegistry } from "../studio/registry/create-registry.js";
import { visibleEntries } from "../studio/registry/registries.js";
import { SidebarSearch } from "../studio/primitives/SidebarSearch.js";
import type { TeamClient } from "./team-client.js";
import { teamSidebarGroups } from "./team-sidebar-groups.js";
import { deriveTeamSidebar, type TeamSidebarSection } from "./team-sidebar-model.js";
import { useTeamRoster, type OrgMembershipEventSource } from "./useTeamRoster.js";

/**
 * Team sidebar pane (Studio/Sidebar `Variant=team`, 3189:150918; spec 2789 R-05): Search,
 * Overview, registered groups (WS-12 Discovery), one section per team, Everyone else, and
 * customer orgs. Board, Analytics and Handoffs appear once their sources exist (A5, WS-15).
 */
const sectionTitle = { margin: "10px 8px 2px", fontSize: 11, letterSpacing: "0.04em", color: "var(--matrix-muted-fg)" } as const;
const row = { display: "flex", justifyContent: "space-between", gap: 8, padding: "5px 8px", fontSize: 13 } as const;
const detail = { color: "var(--matrix-muted-fg)", fontSize: 12, whiteSpace: "nowrap" } as const;

function useGroups(client: TeamClient, organizationId: string): OrganizationGroup[] {
  const [groups, setGroups] = useState<OrganizationGroup[]>([]);
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- per-organization platform read; stale responses are dropped and a failure keeps the people list.
  useEffect(() => {
    let active = true;
    client.groups.list(organizationId)
      .then((next) => { if (active) setGroups(next); })
      .catch((error: unknown) => {
        console.warn("[team] groups unavailable", error instanceof Error ? error.name : "UnknownError");
        if (active) setGroups([]);
      });
    return () => { active = false; };
  }, [client, organizationId]);
  return groups;
}

function Section({ section }: { section: TeamSidebarSection }) {
  return (
    <section aria-label={section.title} data-testid="team-sidebar-section">
      <h3 style={sectionTitle}>{section.title}</h3>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {section.rows.map((entry) => (
          <li key={entry.id} style={row} data-testid="team-sidebar-row">
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.name}</span>
            {entry.detail ? <span style={detail}>{entry.detail}</span> : null}
          </li>
        ))}
      </ul>
      {section.hiddenCount > 0 ? <p style={{ ...detail, margin: "2px 8px" }}>+{section.hiddenCount.toLocaleString("en-US")} more · search to find them</p> : null}
    </section>
  );
}

const ALL_FLAGS_ON = () => true;

export function TeamSidebar({ client, organizationId, events, onOpenOverview, onOpenAnalytics, isFlagOn = ALL_FLAGS_ON }: {
  client: TeamClient;
  organizationId: string;
  events?: OrgMembershipEventSource;
  onOpenOverview?: () => void;
  /** Present when the host can open Org analytics (R-10); the row shows for admins only. */
  onOpenAnalytics?: () => void;
  isFlagOn?: (flag: string) => boolean;
}) {
  const roster = useTeamRoster({ client, organizationId, ...(events ? { events } : {}) });
  const groups = useGroups(client, organizationId);
  const slots = visibleEntries(useRegistry(teamSidebarGroups), isFlagOn);
  const [query, setQuery] = useState("");
  const view = useMemo(() => {
    if (roster.state.status !== "ready") return null;
    return deriveTeamSidebar({
      members: roster.state.members,
      memberCount: roster.state.organization.memberCount,
      groups,
      query,
      viewerIsAdmin: roster.state.viewerRole === "org:admin",
      boardOpenCount: null,
      analyticsAvailable: Boolean(onOpenAnalytics),
    });
  }, [groups, onOpenAnalytics, query, roster.state]);
  const onSelect = (id: "overview" | "board" | "analytics") => (id === "overview" ? onOpenOverview : id === "analytics" ? onOpenAnalytics : undefined);
  if (roster.view.kind === "unavailable") return null;
  return (
    <nav aria-label="Team" style={{ display: "flex", flexDirection: "column", gap: 2, padding: 8, overflowY: "auto", minHeight: 0 }}>
      <SidebarSearch value={query} onChange={setQuery} placeholder="Search team" />
      {(view?.nav ?? [{ id: "overview" as const, label: "Overview", detail: null }]).map((item) => (
        <button key={item.id} type="button" onClick={onSelect(item.id)} className="st-sidebar-row"
          style={{ ...row, border: "none", background: "transparent", color: "inherit", cursor: "pointer", textAlign: "left" }}>
          <span>{item.label}</span>
          {item.detail ? <span style={detail}>{item.detail}</span> : null}
        </button>
      ))}
      {query.trim() ? null : slots.map((slot) => <slot.component key={slot.id} organizationId={organizationId} />)}
      {view?.noMatches ? <p style={{ ...detail, margin: "8px" }}>No one matches “{query.trim()}”</p> : null}
      {view?.sections.map((section) => <Section key={section.id} section={section} />)}
      {roster.view.kind === "error" ? <p role="alert" style={{ ...detail, margin: 8 }}>Couldn't load your team</p> : null}
    </nav>
  );
}
