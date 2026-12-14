import { ArrowUpDown, ChevronRight, Plus } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { Choice, Cut, Row } from "../ui/index.js";
import { computerLabel, connection, sessionsFor, sessionFacts, unique, working } from "./pageData.js";
import { PageButton, PagePlaceMark, PageSearch } from "./PageControls.js";
import type { DirectoryKind, LibraryPagesProps, PageDialog, PlaceRow } from "./pageTypes.js";
import type { PagePreferences } from "./pagePreferences.js";

const captions = { Computers: "Connection", Projects: "Checkouts", Spaces: "Projects" } as const;
const nouns = { Computers: "computer", Projects: "project", Spaces: "Space" } as const;
const sortOptions = ["Default order", "Name", "Session count"].map((text) => ({ id: text, text }));

export interface DirectoryProps {
  host: LibraryPagesProps;
  directory: DirectoryKind;
  preferences: PagePreferences;
  show(dialog: PageDialog | null): void;
}

export function Directory({ host, directory, preferences, show }: DirectoryProps) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("Default order");
  const needle = query.trim().toLowerCase();
  const projects = host.places.Projects;
  const computers = host.places.Computers;
  const collection = host.places[directory].filter((row) => row.scope.kind !== "all");
  const identities = new Map<string, string>();
  const projectKey = (row: PlaceRow) => {
    const cached = identities.get(row.key);
    if (cached) return cached;
    const project = host.projectFor?.(row);
    const key = project?.host.catalog ? JSON.stringify([project.host.catalog.key, project.id]) : row.key;
    identities.set(row.key, key);
    return key;
  };
  const builds = new Map<string, PlaceRow[]>();
  for (const row of collection) {
    const key = directory === "Projects" ? projectKey(row) : row.key;
    const entries = builds.get(key);
    if (entries) entries.push(row);
    else builds.set(key, [row]);
  }
  const list = [...builds.values()].map((occurrences) => {
    const row = occurrences[0]!;
    const records = [...new Map(occurrences.flatMap((entry) => sessionsFor(host.model, entry.scope).map((session) => [session.key, session] as const))).values()];
    const names = preferences.projectsFor(row).map((project) => project.label);
    const sessionProjects = records.flatMap((session) => {
      const facts = sessionFacts(session);
      const project = projects.find((entry) => entry.scope.kind === "project" && entry.scope.id === facts.projectId
        && entry.scope.computerId === facts.computerId);
      return project ? [project.label] : [];
    });
    const details = directory === "Computers" ? connection(row) : directory === "Projects"
      ? unique(occurrences.flatMap(({ scope }) => {
        if (scope.kind !== "project") return [];
        const computer = computers.find((item) => item.scope.id === scope.computerId);
        return computer ? [computerLabel(computer)] : [];
      })).join(", ")
      : unique([...names, ...sessionProjects]).join(", ") || (records.length ? "No project" : "Empty Space");
    return { row, details, total: records.length, working: records.filter(working).length,
      needed: records.filter((session) => sessionFacts(session).status === "needs-you").length };
  }).filter(({ row, details }) => `${computerLabel(row)} ${details}`.toLowerCase().includes(needle));

  if (sort === "Name") list.sort((a, b) => computerLabel(a.row).localeCompare(computerLabel(b.row)));
  if (sort === "Session count") list.sort((a, b) => b.total - a.total);

  const { jump, onRoute, quick } = host;
  useLayoutEffect(() => {
    if (!jump || !quick) return;
    const actions = list.slice(0, 9).map(({ row }) => () => onRoute({ kind: "overview", row }));
    jump.current = actions;
    return () => { if (jump.current === actions) jump.current = []; };
  }, [jump, list, onRoute, quick]);

  const noun = nouns[directory];
  const canCreate = directory === "Computers" ? !!host.onAddComputer : directory === "Projects" ? !!host.folder : !!host.spaces;
  return <section className="st-lib-page st-lib-directory ph-no-capture" aria-label={directory}>
    <header className="st-lib-page-title">
      <h1>{directory}</h1><small>{list.length}</small><span className="st-lib-page-spacer" />
      {canCreate && <PageButton variant="primary" onClick={(event) => {
        if (directory === "Computers") host.onAddComputer?.();
        if (directory === "Projects") host.onRoute({ kind: "new-project" });
        if (directory === "Spaces") show({ kind: "edit", anchor: event.currentTarget });
      }}><Plus aria-hidden />New {noun}</PageButton>}
    </header>
    <div className="st-lib-directory-tools">
      <PageSearch label={`Search ${directory}`} placeholder={`Find ${directory.toLowerCase()}…`} query={query} onChange={setQuery} />
      <Choice label="Sort by" options={sortOptions} value={sort} onChange={setSort} icon={ArrowUpDown} />
    </div>
    <div className="st-lib-directory-row st-lib-directory-caption" aria-hidden>
      <span>Name</span><span>{captions[directory]}</span><span>Sessions</span><span>Working</span><span>Needs you</span>
    </div>
    <div className="st-lib-directory-list">
      {list.map(({ row, details, total, working, needed }, index) => <Row key={row.key} className="st-lib-directory-row"
        data-jump={quick && index < 9 ? index + 1 : undefined} onClick={() => onRoute({ kind: "overview", row })}
        onContextMenu={(event) => {
          if (row.scope.kind === "all") return;
          event.preventDefault();
          show(row.scope.kind === "project" && host.spaces
            ? { kind: "membership", resource: "project", place: row, anchor: event.currentTarget }
            : { kind: "edit", row, anchor: event.currentTarget });
        }}>
        <span>{quick && index < 9 && <kbd>{index + 1}</kbd>}<PagePlaceMark row={row} appearance={preferences.appearance(row)} />
          <Cut>{computerLabel(row)}</Cut></span>
        <Cut title={details}>{details || "—"}</Cut><span>{total}</span>
        <span data-status="working">{working || "–"}</span><span data-status="needs-you">{needed || "–"}</span><ChevronRight aria-hidden />
      </Row>)}
      {!list.length && <p className="st-lib-page-empty">{needle ? "No matches. Try a shorter name." : `No ${directory.toLowerCase()} yet.`}</p>}
    </div>
  </section>;
}
