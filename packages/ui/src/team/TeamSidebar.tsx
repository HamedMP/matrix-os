import { useMemo, useState } from "react";
import { SidebarSearch } from "../studio/primitives/SidebarSearch.js";
import type { TeamClient } from "./team-client.js";
import { useTeamRoster, type OrgMembershipEventSource } from "./useTeamRoster.js";

/**
 * Team sidebar pane (Studio/Sidebar `Variant=team`, 3189:150918), A1–A2 slice:
 * Search and Overview with the member count, then the people matching the
 * search. Board, Analytics, group sections and Handoffs arrive in A5.
 */
export function TeamSidebar({ client, organizationId, events, onOpenOverview }: {
  client: TeamClient;
  organizationId: string;
  events?: OrgMembershipEventSource;
  onOpenOverview?: () => void;
}) {
  const roster = useTeamRoster({ client, organizationId, ...(events ? { events } : {}) });
  const [query, setQuery] = useState("");
  const people = useMemo(() => {
    if (roster.state.status !== "ready") return [];
    const needle = query.trim().toLowerCase();
    return needle ? roster.state.members.filter((member) => member.displayName.toLowerCase().includes(needle)) : [];
  }, [query, roster.state]);
  if (roster.view.kind === "unavailable") return null;
  const count = roster.state.status === "ready" ? roster.state.organization.memberCount : null;
  return (
    <nav aria-label="Team" style={{ display: "flex", flexDirection: "column", gap: 4, padding: 8 }}>
      <SidebarSearch value={query} onChange={setQuery} placeholder="Search team" />
      <button type="button" onClick={onOpenOverview} className="st-sidebar-row" style={{ display: "flex", justifyContent: "space-between", padding: "6px 8px", border: "none", background: "transparent", color: "inherit", cursor: "pointer", fontSize: 13 }}>
        <span>Overview</span>
        {count !== null ? <span style={{ color: "var(--matrix-muted-fg)" }}>{count.toLocaleString("en-US")}</span> : null}
      </button>
      {query.trim() ? (
        people.length === 0 ? <p style={{ margin: "4px 8px", fontSize: 12, color: "var(--matrix-muted-fg)" }}>No one matches “{query.trim()}”</p>
          : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {people.slice(0, 50).map((member) => <li key={member.actorId} style={{ padding: "4px 8px", fontSize: 13 }}>{member.displayName}</li>)}
            </ul>
          )
      ) : null}
    </nav>
  );
}
