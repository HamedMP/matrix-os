import { AppWindow, ArrowRight, ArrowUpRight, Folder, Layers, MessageSquare, Monitor, Pencil, Play, Plus, SquareTerminal, Terminal, UserRound } from "lucide-react";
import { useId, useState, type MouseEvent, type ReactNode } from "react";
import { folderDisplayPath } from "../../folder-browser/folder-browser-directory.js";
import { Cut, Icon, Row, State } from "../ui/index.js";
import { Checkouts, checkoutRows, useProjectCheckouts, type PageCheckout } from "./CheckoutViews.js";
import { StartFolder } from "./Membership.js";
import { PageButton, PagePlaceMark } from "./PageControls.js";
import { ProjectList } from "./ProjectHome.js";
import { OverviewWork, filters, type Filter } from "./OverviewWork.js";
import { attention, computerIdFor, computerLabel, connection, ownerSpace, pageStatuses, placeKey, recentFirst, samePlace, sessionFacts, sessionsFor, unique, working, workingFolderFor } from "./pageData.js";
import type { LaunchKind, LibraryPagesProps, PageDialog, PlaceRow, ProjectBinding, SessionRow } from "./pageTypes.js";
import type { PagePreferences } from "./pagePreferences.js";
import type { StudioProject, StudioSpace } from "@matrix-os/contracts/studio";
import "./views.css";

export const overviewSections = {
  computer: ["Overview", "Work", "Projects", "Spaces", "AI accounts"],
  project: ["Overview", "Board", "Work", "Docs", "Tools", "People", "Checkouts"],
  space: ["Overview", "Tabs", "Projects", "Computers"],
} as const;

function Panel({ title, children, jump, action }: { title: string; children?: ReactNode; jump?: () => void; action?: string }) {

  return <section className="st-lib-page-card">
    <div className="st-lib-page-cap">{title}<span className="st-lib-page-spacer" />
      {jump && <PageButton onClick={jump}>{action ?? title}<ArrowRight size={13} aria-hidden /></PageButton>}
    </div>
    {children}
  </section>;
}

function OverviewLaunchButton({ kind, launch, disabled, primary }: {
  kind: LaunchKind; launch(kind: LaunchKind): void; disabled: boolean; primary?: boolean;
}) {
  const Mark = { chat: MessageSquare, terminal: SquareTerminal, agent: primary ? Plus : Terminal }[kind];
  return <PageButton variant={primary ? "primary" : "outline"} disabled={disabled} onClick={() => launch(kind)}>
    <Mark aria-hidden />New {kind}
  </PageButton>;
}

function ComputerOverviewEmpty({ launch, launchDisabled }: { launch(kind: LaunchKind): void; launchDisabled: boolean }) {
  return <div className="st-lib-computer-empty">
    <SquareTerminal size={24} aria-hidden />
    <h2>No sessions on this computer</h2>
    <p>Start a chat or open a terminal to get to work.</p>
    <div className="st-lib-computer-empty-actions">
      <OverviewLaunchButton kind="chat" launch={launch} disabled={launchDisabled} />
      <OverviewLaunchButton kind="terminal" launch={launch} disabled={launchDisabled} primary />
    </div>
  </div>;
}

function OverviewActions({ kind, spacesReady, launchDisabled, launch, membership }: {
  kind: "project" | "space" | "computer"; spacesReady: boolean; launchDisabled: boolean;
  launch(kind: LaunchKind): void; membership(event: MouseEvent<HTMLElement>, resource: "project" | "projects" | "tabs"): void;
}) {
  const project = kind === "project";
  const space = kind === "space";
  return <>
      {project && spacesReady && <PageButton className="st-lib-space-action" onClick={(event) => membership(event, "project")}><Layers aria-hidden />Add to Space</PageButton>}
      {space && spacesReady ? <>
        <PageButton className="st-lib-space-action" onClick={(event) => membership(event, "projects")}><Folder aria-hidden />Add project</PageButton>
        <PageButton className="st-lib-space-action" onClick={(event) => membership(event, "tabs")}><Plus aria-hidden />Add tabs</PageButton>
      </> : !space && <OverviewLaunchButton kind="chat" launch={launch} disabled={launchDisabled} />}
      {project && <OverviewLaunchButton kind="agent" launch={launch} disabled={launchDisabled} />}
      <OverviewLaunchButton kind={space ? "agent" : "terminal"} launch={launch} disabled={launchDisabled} primary />
  </>;
}

function OverviewHeader({ row, title, info, appearance, spacesReady, canEdit, launchDisabled, launch, detach, edit, membership }: {
  row: PlaceRow; title: string; info?: string; appearance?: ReturnType<PagePreferences["appearance"]>;
  spacesReady: boolean; canEdit: boolean; launchDisabled: boolean;
  launch(kind: LaunchKind): void; detach?: (row: PlaceRow) => void; edit(event: MouseEvent<HTMLElement>): void;
  membership(event: MouseEvent<HTMLElement>, resource: "project" | "projects" | "tabs"): void;
}) {
  const titleId = useId();
  const project = row.scope.kind === "project";
  const space = row.scope.kind === "space";
  const computer = !space && !project;
  return <header className="st-lib-page-title">
      {project ? <h1 aria-labelledby={titleId}><PageButton className="st-lib-edit-project" aria-label={`Edit project ${title}`}
        title="Edit project name and icon" onClick={edit}><PagePlaceMark row={row} appearance={appearance} />
        <Cut id={titleId}>{title}</Cut><Pencil size={14} aria-hidden /></PageButton></h1>
        : <>{computer && !appearance?.icon ? <Monitor size={20} aria-hidden />
          : <PagePlaceMark row={row} appearance={appearance} />}<h1 title={title}>{title}</h1>
          {canEdit && <Icon label={space ? "Edit Space" : "Edit computer"} icon={Pencil} onClick={edit} />}</>}
      {info && <small><Cut>{info}</Cut></small>}<span className="st-lib-page-spacer" />
      {detach && (project || space) && <Icon label="Open in new window" icon={AppWindow} action={() => detach?.(row)} />}
      <OverviewActions kind={project ? "project" : space ? "space" : "computer"} spacesReady={spacesReady}
        launchDisabled={launchDisabled} launch={launch} membership={membership} />

    </header>;
}

function overviewMetrics(row: PlaceRow, kind: "computer" | "project" | "space", workTitle: string, items: readonly SessionRow[],
  targetComputers: readonly PlaceRow[], projectCount: number, computerCount: number, spaceCount: number, locations: readonly PageCheckout[]) {
  const computer = kind === "computer";
  const project = kind === "project";
  const space = kind === "space";
  const all = row.scope.kind === "all";
  const info = computer ? all
    ? `${targetComputers.filter((entry) => entry.computer?.connection === "connected").length} online · ${targetComputers.filter((entry) => entry.computer?.connection !== "connected").length} unavailable`
    : connection(row, true) : space
    ? `${projectCount} ${projectCount === 1 ? "project" : "projects"} · ${computerCount} ${computerCount === 1 ? "computer" : "computers"}`
    : items.flatMap((item) => sessionFacts(item).git?.checkout.githubRepository ?? [])[0];
  const running = items.filter((item) => sessionFacts(item).kind === "agent" && working(item)).length;
  const stats: Array<{ label: string; value: number; section: string; filter?: Filter }> =
    computer ? [
      { label: "Agents running", value: running, section: workTitle, filter: "Running" },
      { label: "Needs attention", value: items.filter(attention).length, section: workTitle, filter: "Needs attention" },
      { label: "Project folders", value: projectCount, section: "Projects" },
      { label: "Spaces", value: spaceCount, section: "Spaces" },
    ] : project ? [
      { label: "Agents running", value: running, section: workTitle, filter: "Running" },
      { label: "Terminals", value: items.filter((item) => sessionFacts(item).kind === "terminal").length, section: workTitle, filter: "Terminals" },
      { label: "Chats", value: items.filter((item) => sessionFacts(item).kind === "chat").length, section: workTitle, filter: "Chats" },
      { label: "Checked out on", value: unique(locations.map(({ computerId }) => computerId)).length, section: "Checkouts" },
    ] : [
      { label: "Saved tabs", value: items.length, section: workTitle },
      { label: "Agents running", value: running, section: workTitle, filter: "Running" },
      { label: "Projects", value: projectCount, section: "Projects" },
      { label: "Computers", value: computerCount, section: "Computers" },
    ];

  return { info, stats };
}

export interface OverviewProps {
  host: LibraryPagesProps;
  row: PlaceRow;
  section?: string;
  records: readonly StudioSpace[];
  preferences: PagePreferences;
  show(dialog: PageDialog | null): void;
}

function linkedToComputer(host: LibraryPagesProps, row: PlaceRow, record: StudioSpace | undefined, computerId: string) {
  if (row.scope.kind !== "space") return false;
  if (row.scope.computerId === computerId) return true;
  const computers = host.spaces?.computers;
  if (!computers || !record) return false;
  const placement = record.placement.kind === "computer" ? record.placement.computer : undefined;
  const folder = record.linkedProject?.folder.computer;
  return [placement, folder].some((identity) => identity && computerIdFor(identity, computers) === computerId);
}

function overviewData(host: LibraryPagesProps, row: PlaceRow, records: readonly StudioSpace[], preferences: PagePreferences,
  binding: ProjectBinding | null | undefined, read: StudioProject | undefined) {
  const project = row.scope.kind === "project";
  const space = row.scope.kind === "space";
  const computer = !space && !project;
  const all = row.scope.kind === "all";
  const kind: keyof typeof overviewSections = computer ? "computer" : space ? "space" : "project";
  const workTitle = space ? "Tabs" : "Work";
  const title = row.computer?.kind === "local" ? computerLabel({ ...row, label: preferences.label(row) }) : preferences.label(row);
  const places = host.places;
  const targetComputers = places.Computers.filter((entry) => entry.scope.kind === "computer");
  const record = ownerSpace(row, records);
  const projectOccurrences = project && binding?.host.catalog ? places.Projects.filter((item) => {
    const candidate = host.projectFor?.(item);
    return candidate?.id === binding.id && candidate.host.catalog?.key === binding.host.catalog?.key;
  }) : [];
  const occurrenceSessions = [...new Map([row, ...projectOccurrences]
    .flatMap((entry) => sessionsFor(host.model, entry.scope).map((session) => [session.key, session] as const))).values()];
  const items = occurrenceSessions.sort(recentFirst);
  const locations = project ? checkoutRows(read, row, items, host.classifyCheckout) : [];
  const start = preferences.appearance(row)?.start ?? workingFolderFor(row, host, record);
  const tabs = overviewSections[kind];
  const savedProjects = preferences.projectsFor(row);
  const savedProjectKeys = new Set(savedProjects.map((entry) => placeKey(entry)));
  const matchingProjects = places.Projects.filter((entry) => entry.scope.kind === "project"
    && (computer ? all || entry.scope.computerId === row.scope.id : savedProjectKeys.has(placeKey(entry))
      || items.some((item) => {
        const session = sessionFacts(item);
        return session.projectId === entry.scope.id && session.computerId === (entry.scope as typeof entry.scope & { computerId?: string }).computerId;
      })));
  const computerIds = project ? locations.map(({ computerId }) => computerId)
    : items.flatMap((item) => sessionFacts(item).computerId ?? []);
  if (space && start?.computerId) computerIds.push(start.computerId);
  const usedIds = new Set(computerIds);
  const usedComputers = targetComputers.filter((entry) => usedIds.has(entry.scope.id));
  const itemKeys = new Set(items.map(({ key }) => key));
  const spaces = places.Spaces.filter((entry) => {
    const projects = preferences.projectsFor(entry);
    if (row.scope.kind === "computer") {
      const computerId = row.scope.id;
      if (linkedToComputer(host, entry, ownerSpace(entry, records), computerId)) return true;
      if (projects.some(({ scope }) => scope.kind === "project" && scope.computerId === computerId)) return true;
    }
    return projects.some(({ scope }) => samePlace(scope, row.scope))
      || sessionsFor(host.model, entry.scope).some((item) => itemKeys.has(item.key));
  });

  const launchDisabled = !start || !host.onLaunch || !targetComputers.some((entry) => entry.scope.id === start.computerId
    && entry.computer?.connection === "connected" && !entry.unavailable);
  const canEdit = !all && (!space || !!record);
  const directoryComputer = all ? undefined : row.scope.id;
  const spacesReady = host.spaces?.controller.getSnapshot().status === "ready";
  const resume = items.find(({ key }) => key === host.activeSessionKey) ?? items[0];
  return { project, space, computer, all, kind, workTitle, title, targetComputers, record, items, locations, start, tabs,
    savedProjectKeys, matchingProjects, usedComputers, spaces, launchDisabled, canEdit, spacesReady, resume, directoryComputer };
}

function linkedPlaceRows(host: LibraryPagesProps, linked: readonly PlaceRow[], preferences: PagePreferences, fromSpace: boolean,
  savedProjectKeys: ReadonlySet<string>, choose: (row: PlaceRow) => void, menu: (event: MouseEvent<HTMLElement>, row: PlaceRow) => void) {
    return linked.length ? linked.map((entry) => {
      const linkedItems = sessionsFor(host.model, entry.scope);
      const count = linkedItems.length;
      const computers = unique(linkedItems.flatMap((item) => sessionFacts(item).computerId ?? [])).length;
      const details = entry.scope.kind === "space"
        ? `${count} ${count === 1 ? "tab" : "tabs"} across ${computers} ${computers === 1 ? "computer" : "computers"}`
        : entry.scope.kind === "project" && entry.path ? folderDisplayPath(entry.path)
        : `${linkedItems.length} ${linkedItems.length === 1 ? "session" : "sessions"}`;
      const subtitle = fromSpace && entry.scope.kind === "project"
        ? `${savedProjectKeys.has(placeKey(entry)) ? "Linked project" : "From saved tabs"} · ${linkedItems.length} sessions` : details;
      return <Row className="st-lib-resource" key={entry.key} onClick={() => choose(entry)}
        onContextMenu={(event) => menu(event, entry)}>
        <PagePlaceMark row={entry} appearance={preferences.appearance(entry)} />
        <Cut>{preferences.label(entry)}<Cut className="st-lib-page-details">{subtitle}</Cut></Cut>
        {entry.unavailable ? <small>Offline</small> : <ArrowUpRight size={14} aria-hidden />}
      </Row>;
    }) : <p className="st-lib-page-empty">Nothing linked here yet.</p>;
  }

function accountRows(items: readonly SessionRow[]) {
    const agents = items.map(sessionFacts).filter((entry) => entry.kind === "agent" && entry.account);
    const names = unique(agents.flatMap((entry) => entry.account ?? []));
    return names.length ? names.map((account) => <div className="st-lib-resource" key={account}>
      <UserRound aria-hidden /><Cut>{account}<Cut className="st-lib-page-details">
        {unique(agents.filter((entry) => entry.account === account).flatMap((entry) => entry.driver ?? [])).join(" · ")}
      </Cut></Cut>
    </div>) : <p className="st-lib-page-empty">No agents using AI accounts here.</p>;
  }

const secondarySections = {
  computer: ["Spaces", "Projects", "AI accounts"], project: ["Checkouts", "Spaces", "Docs"], space: ["Computers", "Projects", "Resume"],
} as const;

const overviewWorkTitles = { space: "Saved tabs", project: "Recent work", computer: "Live now" } as const;

function OverviewColumns({ stats, go, workTitle, kind, displayWork, locationsAvailable, secondary, resources, resume, open }: {
  stats: ReturnType<typeof overviewMetrics>["stats"]; go(section: string, filter?: Filter): void; workTitle: string;
  kind: keyof typeof overviewSections; displayWork: ReactNode; locationsAvailable: boolean; secondary: readonly string[];
  resources: Readonly<Record<string, ReactNode>>; resume?: SessionRow; open(row: SessionRow): void;
}) {
  return <div className="st-lib-page-columns">
    <div className="st-lib-page-stack">
      <div className="st-lib-page-metrics">
  {stats.map((stat) => <PageButton key={stat.label} onClick={() => go(stat.section, stat.filter)}>
    <small>{stat.label}</small><b>{stat.section === "Checkouts" && !locationsAvailable ? "—" : stat.value}</b>
  </PageButton>)}
      </div>
      <Panel title={overviewWorkTitles[kind]} action="View all" jump={() => go(workTitle)}>{displayWork}</Panel>
    </div>
    <div className="st-lib-page-stack">
      {secondary.map((tab) => <Panel key={tab} title={tab} jump={tab === "Resume" || (tab === "Spaces" && kind === "project") ? undefined : () => go(tab)}>
  {tab === "Docs" ? <p className="st-lib-page-empty">No project documents reported.</p>
    : tab === "Resume" ? <PageButton className="st-lib-resource" disabled={!resume} onClick={() => resume && open(resume)}>
      <Play aria-hidden />{resume ? sessionFacts(resume).title : "No saved tab"}</PageButton> : resources[tab]}
      </Panel>)}
    </div>
  </div>;
}

function WorkControls({ filter, setFilter, workTitle, space, computer, group, setGroup, finished, setFinished }: {
  filter: Filter; setFilter(filter: Filter): void; workTitle: string; space: boolean; computer: boolean; group: boolean;
  setGroup(group: boolean): void; finished: boolean; setFinished(finished: boolean): void;
}) {
  const alternate = computer !== group ? "computer" : "project";
  return <div className="st-lib-work-controls" aria-label={`Filter ${workTitle.toLowerCase()}`}>
    {filters.map((name) => <PageButton key={name} aria-pressed={name === filter} onClick={() => setFilter(name)}>{name}</PageButton>)}
    <span className="st-lib-page-spacer" />{!space && <>
      <PageButton variant="outline" onClick={() => setGroup(!group)}>Group by {alternate}</PageButton>
      <PageButton variant="outline" onClick={() => setFinished(!finished)}>{finished ? "Hide finished" : "Show finished"}</PageButton>
    </>}
  </div>;
}

function ProjectBoard({ items, open }: { items: readonly SessionRow[]; open(row: SessionRow): void }) {
  return <div className="st-lib-project-board">
    {(["needs-you", "working", "done"] as const).map((status) => <Panel title={pageStatuses[status]} key={status}>
      {items.filter((item) => sessionFacts(item).status === status).map((item) => <Row className="st-lib-resource" key={item.key}
        onClick={() => open(item)}><State status={pageStatuses[status]} /><Cut>{sessionFacts(item).title}</Cut></Row>)}
    </Panel>)}
  </div>;
}

function selectedBody(kind: keyof typeof overviewSections, section: string, panels: {
  projectList: ReactNode; checkouts: ReactNode; columns: ReactNode; work: ReactNode; board: ReactNode; resource: ReactNode;
}) {
  if (section === "Overview") return panels.columns;
  if (section === "Tabs" || section === "Work") return panels.work;
  if (kind === "computer" && section === "Projects") return panels.projectList;
  if (kind === "project" && section === "Checkouts") return panels.checkouts;
  if (kind === "project" && section === "Board") return panels.board;
  return <Panel title={section}>{panels.resource ?? <p className="st-lib-page-empty">Nothing linked here yet.</p>}</Panel>;
}

export function Overview({ host, row, section = "Overview", records, preferences, show }: OverviewProps) {
  const [filter, setFilter] = useState<Filter>("All");
  const [finished, setFinished] = useState(false);
  const [group, setGroup] = useState(false);
  const binding = row.scope.kind === "project" ? host.projectFor?.(row) : null;
  const reader = useProjectCheckouts(binding);
  const { space, computer, kind, workTitle, title, targetComputers, record, items, locations, start, tabs,
    savedProjectKeys, matchingProjects, usedComputers, spaces, launchDisabled, canEdit, spacesReady, resume, directoryComputer } = overviewData(host, row, records, preferences, binding, reader?.project);
  const overview = section === "Overview";
  const choose = (entry: PlaceRow, next?: string) => host.onRoute({ kind: "overview", row: entry, section: next });
  function go(next: string, nextFilter: Filter = "All") {
    setFilter(nextFilter);
    choose(row, next);
  }

  function edit(event: MouseEvent<HTMLElement>, target = row) {
    event.preventDefault();
    show({ kind: "edit", row: target, anchor: event.currentTarget });
  }
  function membership(event: MouseEvent<HTMLElement>, resource: "tab" | "tabs" | "project" | "projects", target = row, tab?: SessionRow) {
    event.preventDefault();
    show({ kind: "membership", resource, place: target, tab, anchor: event.currentTarget });
  }
  function launch(kind: LaunchKind) {
    if (start) host.onLaunch?.(kind, { row, ...start });
  }
  const { info, stats } = overviewMetrics(row, kind, workTitle, items, targetComputers, matchingProjects.length, usedComputers.length, spaces.length, locations);
  const links = (entries: readonly PlaceRow[]) => linkedPlaceRows(host, entries, preferences, space, savedProjectKeys,
    choose, (event, entry) => entry.scope.kind === "project" && host.spaces ? membership(event, "project", entry) : edit(event, entry));
  const checkoutView = (compact: boolean) => <Checkouts row={row} locations={locations} computers={targetComputers} sessions={items} compact={compact}
    loading={!!binding?.host.catalog && !reader} onOpen={host.onOpenSession} onCheckouts={() => go("Checkouts")} onLaunch={host.onLaunch} />;
  const resources: Record<string, ReactNode> = {
    Computers: links(usedComputers), Checkouts: checkoutView(true), Projects: links(overview && computer ? matchingProjects.slice(0, 5) : matchingProjects),
    Spaces: links(spaces), "AI accounts": accountRows(items),
  };
  const secondary = secondarySections[kind];

  const displayWork = overview && row.scope.kind === "computer" && items.length === 0
    ? <ComputerOverviewEmpty launch={launch} launchDisabled={launchDisabled} />
    : <OverviewWork host={host} row={row} overview={overview} filter={filter} finished={finished} group={group}
    items={items} targetComputers={targetComputers} spaces={spaces} preferences={preferences} choose={choose}
    addTabs={(event) => membership(event, "tabs")} addToSpace={(event, tab) => membership(event, "tab", row, tab)} />;

  return <section className="st-lib-page st-lib-overview ph-no-capture" aria-label={`${title} overview`}>
    <OverviewHeader row={row} title={title} info={info} appearance={preferences.appearance(row)} spacesReady={spacesReady}
      canEdit={canEdit} launchDisabled={launchDisabled} launch={launch} detach={host.onDetach} edit={edit} membership={membership} />
    <nav className="st-lib-page-tabs" aria-label={`${title} sections`}>
      {tabs.map((tab) => <PageButton key={tab} aria-current={tab === section ? "page" : undefined} onClick={() => go(tab)}>{tab}</PageButton>)}
    </nav>
    <div className="st-lib-page-body">
      {space && <StartFolder key={row.key} host={host} row={row} record={record} preferences={preferences} />}
      {selectedBody(kind, section, {
        projectList: <ProjectList host={host} projects={matchingProjects} preferences={preferences} show={show} computerId={directoryComputer} />,
        checkouts: checkoutView(false),
        columns: <OverviewColumns stats={stats} go={go} workTitle={workTitle} kind={kind} displayWork={displayWork}
          locationsAvailable={locations.length > 0} secondary={secondary} resources={resources} resume={resume} open={host.onOpenSession} />,
        work: <><WorkControls filter={filter} setFilter={setFilter} workTitle={workTitle} space={space} computer={computer}
          group={group} setGroup={setGroup} finished={finished} setFinished={setFinished} /><Panel title={section}>{displayWork}</Panel></>,
        board: <ProjectBoard items={items} open={host.onOpenSession} />,
        resource: resources[section],
      })}
    </div>
  </section>;
}
