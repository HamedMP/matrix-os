import { ChevronRight, Folder, Plus } from "lucide-react";
import type { MouseEvent } from "react";
import { Cut } from "../ui/index.js";
import { sessionHarness } from "../sessions/harness.js";
import { BranchLink } from "./CheckoutViews.js";
import { PageButton, PagePlaceMark, SessionBadge, SessionMark } from "./PageControls.js";
import { attention, sessionFacts, sessionsFor, working } from "./pageData.js";
import type { LibraryPagesProps, PlaceRow, SessionRow } from "./pageTypes.js";
import type { PagePreferences } from "./pagePreferences.js";

export const filters = ["All", "Agents", "Terminals", "Chats", "Running", "Needs attention"] as const;
export type Filter = (typeof filters)[number];
const projectKey = (project: string | null | undefined, computer?: string) => JSON.stringify([project, computer]);

function matches(row: SessionRow, filter: Filter, showFinished: boolean) {
  const session = sessionFacts(row);
  switch (filter) {
    case "All": return showFinished || session.status !== "done";
    case "Agents": return session.kind === "agent";
    case "Terminals": return session.kind === "terminal";
    case "Chats": return session.kind === "chat";
    case "Running": return session.kind === "agent" && working(row);
    case "Needs attention": return attention(row);
  }
}

function workGroups(host: LibraryPagesProps, row: PlaceRow, items: readonly SessionRow[], targetComputers: readonly PlaceRow[],
  spaces: readonly PlaceRow[], overview: boolean, group: boolean, filter: Filter, finished: boolean) {
  const { places } = host;
  const project = row.scope.kind === "project";
  const space = row.scope.kind === "space";
  const computer = !space && !project;
  const list = overview ? space ? items : items.filter((item) => {
    const session = sessionFacts(item);
    return session.status !== "offline" && (session.status !== "done" || session.git?.checkout.root !== session.git?.checkout.repositoryRoot);
  }).slice(0, 8) : items.filter((item) => matches(item, filter, finished || space));
  const groupByComputer = computer ? group : !group;
  const computers = new Map(targetComputers.map((entry) => [entry.scope.id, entry]));
  const projects = new Map(places.Projects.flatMap((entry) => entry.scope.kind === "project" ? [[projectKey(entry.scope.id, entry.scope.computerId), entry] as const] : []));
  const spaceBySession = new Map<string, PlaceRow>();
  for (const entry of spaces) {
    for (const session of sessionsFor(host.model, entry.scope)) {
      if (!spaceBySession.has(session.key)) spaceBySession.set(session.key, entry);
    }
  }
  const groups = new Map<string, { place?: PlaceRow; entries: SessionRow[] }>();
  for (const item of list) {
    const session = sessionFacts(item);
    const place = space ? undefined : groupByComputer ? computers.get(session.computerId ?? "")
      : projects.get(projectKey(session.projectId, session.computerId));
    const id = place?.key ?? "";
    const current = groups.get(id);
    if (current) current.entries.push(item);
    else groups.set(id, { place, entries: [item] });
  }
  return { groups, computers, projects, spaceBySession, groupByComputer, space, project };
}

export function OverviewWork({ host, row, overview, group, filter, finished, items, targetComputers, spaces,
  preferences, choose, addTabs, addToSpace }: {
  host: LibraryPagesProps; row: PlaceRow; overview: boolean; group: boolean; filter: Filter; finished: boolean;
  items: readonly SessionRow[]; targetComputers: readonly PlaceRow[]; spaces: readonly PlaceRow[];
  preferences: PagePreferences; choose(row: PlaceRow, section?: string): void;
  addTabs(event: MouseEvent<HTMLElement>): void; addToSpace(event: MouseEvent<HTMLElement>, tab: SessionRow): void;
}) {
  const { groups, computers, projects, spaceBySession, groupByComputer, space, project } =
    workGroups(host, row, items, targetComputers, spaces, overview, group, filter, finished);
  const all = row.scope.kind === "all";
  if (!groups.size) return <div className="st-lib-page-empty">
    {space && !items.length ? "Add a session from any computer to get started." : "No sessions match this view."}
    {space && !items.length && host.spaces && <PageButton onClick={addTabs}><Plus aria-hidden />Add existing session</PageButton>}
  </div>;
  return [...groups].map(([key, { place, entries }]) => <div key={key} className="st-lib-work-group">
    {place && <PageButton className="st-lib-work-group-link" onClick={() => choose(place)}>
      <PagePlaceMark row={place} appearance={preferences.appearance(place)} />{preferences.label(place)} <small>{entries.length}</small>
      <ChevronRight size={12} aria-hidden />
    </PageButton>}
    {!place && !space && !groupByComputer && <div className="st-lib-work-group-link st-lib-work-unprojected">
      <Folder size={15} aria-hidden />No project <small>{entries.length}</small>
    </div>}
    {entries.map((item) => {
      const session = sessionFacts(item);
      const machine = computers.get(session.computerId ?? "");
      const relatedProject = projects.get(projectKey(session.projectId, session.computerId));
      const place = project && groupByComputer ? spaceBySession.get(item.key) : machine;
      const showTag = (space || all || project) && place;
      return <div className="st-lib-work-entry" key={item.key}>
        <PageButton className="st-lib-work-subject" title={session.title} onClick={() => host.onOpenSession(item)}
          onContextMenu={host.spaces ? (event) => addToSpace(event, item) : undefined}>
          <SessionMark row={item} />
          <Cut>{session.title}<Cut className="st-lib-page-details">
            {session.kind === "agent" ? [sessionHarness(session.driver).name, session.account].filter(Boolean).join(" · ") || "Agent"
              : [session.kind === "chat" ? "Chat" : "Terminal", relatedProject?.label].filter(Boolean).join(" · ")}
          </Cut></Cut>
        </PageButton>
        {relatedProject && (!overview || project || session.git?.checkout.root !== session.git?.checkout.repositoryRoot)
          && <BranchLink row={item} onClick={() => choose(relatedProject, "Checkouts")} />}
        {showTag && <PageButton className="st-lib-work-tag" onClick={() => choose(place)}>
          <PagePlaceMark row={place} appearance={preferences.appearance(place)} /><Cut>{preferences.label(place)}</Cut>
        </PageButton>}
        <SessionBadge row={item} onClick={() => host.onOpenSession(item)} />
      </div>;
    })}
  </div>);
}
