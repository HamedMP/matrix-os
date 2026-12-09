import { ChartColumn, GitPullRequestArrow, LayoutGrid, User, Users } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { RabbitsIcon, SearchField, SidebarItem } from "@matrix-os/studio-ui";
import { focusOnRailEnter, KIND, openAnalytics, openBoard, openEmployee, showOverview } from "./actions";
import { FIGMA_HANDOFFS } from "./fixtures";
import { matchesSearch } from "./model";
import { useTeam } from "./store";

/** Team sidebar (L6.2 3185:127150, 33.1 3138:85252): search, Overview / Board / Analytics, groups, handoffs. */
export function TeamSidebar() {
  const client = useClient();
  const { view } = useTeam();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const activeId = useWorkspace((state) => state.activeTabId);
  const ctx = () => shellContext(client);
  useEffect(() => { focusOnRailEnter(shellContext(client)); }, [client]);
  const groups = view.groups
    .map((group) => ({ ...group, members: group.members.filter((member) => matchesSearch(query, member.name, member.meta)) }))
    .filter((group) => group.members.length > 0);
  const total = view.people.length + view.employees.length;

  return (
    <div className="flex h-full flex-col gap-px overflow-y-auto px-2 pt-0.5 pb-2">
      <SearchField
        ref={search}
        placeholder="Search team"
        aria-label="Search team"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); search.current?.blur(); } }}
        className="shrink-0"
      />
      <SidebarItem icon={Users} label="Overview" meta={total ? String(total) : undefined} selected={activeId === KIND.overview} onClick={() => showOverview(ctx())} />
      <SidebarItem icon={LayoutGrid} label="Board" meta={view.openTickets !== null ? `${view.openTickets} open` : undefined} selected={activeId === KIND.board} onClick={() => openBoard(ctx())} />
      <SidebarItem icon={ChartColumn} label="Analytics" selected={activeId === KIND.analytics} onClick={() => openAnalytics(ctx())} />

      {groups.map((group) => (
        <div key={group.id} role="group" aria-label={group.name} className="flex flex-col gap-px">
          <div className="type-overline flex h-7 items-end px-2 pb-1.5 text-text-muted">{group.name} · {group.members.length}</div>
          {group.members.map((member) => (
            <SidebarItem
              key={member.id}
              icon={member.kind === "ai" ? RabbitsIcon : User}
              label={member.name}
              meta={member.meta}
              selected={activeId === `${KIND.employee}:${member.id}`}
              onClick={() => (member.kind === "ai" ? openEmployee(ctx(), member) : showOverview(ctx()))}
            />
          ))}
        </div>
      ))}

      {fixtureActive("figma") && !query ? (
        <div role="group" aria-label="Handoffs" className="flex flex-col gap-px">
          <div className="type-overline flex h-7 items-end px-2 pb-1.5 text-text-muted">Handoffs · {FIGMA_HANDOFFS.length}</div>
          {FIGMA_HANDOFFS.map((handoff) => (
            <SidebarItem key={handoff.id} icon={GitPullRequestArrow} label={handoff.title} meta={handoff.meta} onClick={() => openBoard(ctx())} />
          ))}
        </div>
      ) : null}
      {query && groups.length === 0 ? <div className="type-small px-2 py-1.5 text-text-faint">No one matches “{query}”.</div> : null}
    </div>
  );
}
