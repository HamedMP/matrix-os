import { PlaceMark, PlaceNavigation, PlaceStat } from "./LibraryPlace.js";
import { ScopeCard } from "./ScopePageChrome.js";
import { PlaceTitle } from "./PlaceTitle.js";
import { Button } from "../../Button.js";
import { useLayoutEffect, useState } from "react";
import { ChevronDown, Folder, Layers, ListFilter, MessageSquare, Monitor, Plus, SquareTerminal } from "lucide-react";
import { HerdrAgentMark } from "../../terminal/HerdrAgentMark.js";
import { SidebarSearch } from "../primitives/SidebarSearch.js";
import { statusLabel } from "../primitives/primitive-model.js";
import { Status } from "../primitives/Status.js";
import { directories, useLibrary, views, type LibraryState } from "./LibraryContext.js";
import { Menu, ContextMenu } from "./Menu.js";
import type { SidebarRow } from "../model/session-tree.js";
import type { StudioSidebarV1ScopeRow } from "../model/sidebar-v1.js";

type Entry = {
  id: string;
  title: string;
  detail?: string;
  kind: string;
  status?: string;
  computer?: string;
  scope?: StudioSidebarV1ScopeRow;
  row?: Extract<SidebarRow, { type: "chat" | "session" }>;
  run: () => void;
};
function results(lib: LibraryState, local: boolean) {
  const output: Entry[] = [];
  const directory = directories.find((d) => d === lib.page);
  if (directory) {
    for (const r of lib.scopes[directory]) {
      const host = lib.scopes.Computers.find(
        (c) => c.scope.id === (r.scope.kind === "project" ? r.scope.computerId : undefined),
      );
      output.push({
        id: r.key,
        title: r.label,
        detail: r.unavailable
          ? "Unavailable"
          : [host?.label, r.path, r.computer?.meta, r.computer?.connection].filter(Boolean).join(" · "),
        kind: directory,
        scope: r,
        run: () => lib.choose(r),
      });
    }
    return output;
  }
  const list = local
    ? [...lib.model.rows, ...lib.model.terminalRows]
    : (lib.inventory?.() ?? [...lib.model.rows, ...lib.model.terminalRows]);
  const used = new Set<string>();
  for (const r of list) {
    if (r.type !== "session" && r.type !== "chat") continue;
    const item = r.type === "session" ? r.session : r.chat;
    const key = r.type === "session" ? (r.terminalKey ?? r.key) : r.key;
    if (used.has(key)) continue;
    used.add(key);
    const kind =
      r.type === "chat" || r.session.kind === "chat"
        ? "Chats"
        : r.session.agent || r.session.kind === "agent"
          ? "Agents"
          : "Terminals";
    if (lib.page && lib.page !== views[0] && lib.page !== kind) continue;
    const computer =
      r.type === "session" ? lib.scopes.Computers.find((c) => c.scope.id === r.computerId)?.label : r.computerChip;
    const project =
      r.type === "session"
        ? lib.scopes.Projects.find(
            (p) => p.scope.kind === "project" && p.scope.id === r.projectId && p.scope.computerId === r.computerId,
          )?.label
        : null;
    output.push({
      id: key,
      title: item.title || item.id,
      detail: [project, computer, item.meta].filter(Boolean).join(" · "),
      kind,
      status: statusLabel(item.status),
      computer,
      row: r,
      run: () => {
        lib.show(null);
        lib.onOpen(r);
      },
    });
  }
  return output;
}

function Pick({
  label,
  value,
  values,
  select,
}: {
  label: string;
  value: string;
  values: string[];
  select: (s: string) => void;
}) {
  return (
    <Menu
      label={label}
      sections={[
        {
          id: label,
          items: values.map((name) => ({ id: name, label: name, checked: name === value, onSelect: () => select(name) })),
        },
      ]}
      trigger={
        <button type="button" aria-label={label + " · " + value}>
          <ListFilter />
          {label} · {value}
          <ChevronDown />
        </button>
      }
    />
  );
}
export function LibraryDirectory() {
  const lib = useLibrary();
  if (!lib) return null;
  if (!lib.page && lib.project) return <ProjectOverview key={lib.project.key} lib={lib} row={lib.project} />;
  if (!lib.page) return null;
  return <Page key={lib.page} lib={lib} />;
}
function ProjectOverview({ lib, row }: { lib: LibraryState; row: StudioSidebarV1ScopeRow }) {
  const [section, setSection] = useState("Overview");
  const scope = row.scope;
  if (scope.kind !== "project") return null;
  const machine = lib.scopes.Computers.find((c) => c.scope.id === scope.computerId);
  const sessions = results(lib, true);
  return (
    <section className="st-scope-page st-library-project ph-no-capture" data-place="" aria-label="Project overview">
      <header className="st-scope-header">
        <span className="st-project-page-icon" aria-hidden>
          {Array.from(row.label)[0]?.toLowerCase()}
        </span>
        <PlaceTitle title={row.label} kind="Project" rename={lib.projectRename?.(row)} />
        <small>{machine?.label}</small>
        <span className="st-tabbar-spacer" />
        <Button tone="studio" variant="outline" size="sm" onClick={lib.onNewChat}>
          <MessageSquare aria-hidden />
          New chat
        </Button>
        <Button tone="studio" variant="primary" size="sm" onClick={lib.onNew}>
          <SquareTerminal aria-hidden />
          New terminal
        </Button>
      </header>
      <PlaceNavigation name={row.label} sections={["Overview", "Work"]} selected={section} onChange={setSection} />
      {section === "Overview" && (
        <div className="st-scope-stats">
          {["Agents", "Terminals", "Chats"].map((kind) => (
            <PlaceStat key={kind} value={sessions.filter((s) => s.kind === kind).length} label={kind} />
          ))}
          <PlaceStat
            label="Needs attention"
            value={sessions.filter((s) => s.status === "Needs you" || s.status === "Failed").length}
          />
        </div>
      )}
      <div className={section === "Overview" ? "st-scope-grid" : "st-scope-main"}>
        <ScopeCard title={section === "Overview" ? "Recent work" : "Sessions"} count={sessions.length}>
          {!sessions.length && <p className="st-scope-quiet">No sessions in this project yet.</p>}
          {sessions.map((e) => (
            <button key={e.id} type="button" className="st-row" onClick={e.run}>
              {e.kind === "Chats" ? <MessageSquare aria-hidden /> : <SquareTerminal aria-hidden />}
              <span className="st-library-title">{e.title}</span>
              <small>{e.status}</small>
            </button>
          ))}
        </ScopeCard>
        {section === "Overview" && (
          <ScopeCard title="Location">
            {machine && (
              <button className="st-row" type="button" onClick={() => lib.choose(machine)}>
                <PlaceMark row={machine} />
                {machine.label}
              </button>
            )}
            <p className="st-scope-quiet">No folder reported</p>
          </ScopeCard>
        )}
      </div>
    </section>
  );
}

function Page({ lib }: { lib: LibraryState }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("All");
  const [by, setBy] = useState("None");
  const [sort, setSort] = useState("Default");
  const [local, setLocal] = useState(false);
  const directory = directories.find((d) => d === lib.page);
  const all = results(lib, local);
  const entries = all.filter(
    (e) =>
      (status === "All" || e.status === status) &&
      [e.title, e.detail, e.kind, e.status].join(" ").toLowerCase().includes(query.toLowerCase().trim()),
  );
  if (sort === "Name") entries.sort((a, b) => a.title.localeCompare(b.title));
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    const label = (by === "Status" ? e.status : by === "Computer" ? e.computer : by === "Type" ? e.kind : "") ?? "Other";
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(e);
  }
  const ordered = [...groups.values()].flat();
  useLayoutEffect(() => {
    lib.jump.current = ordered.slice(0, 9).map((e) => e.run);
    return () => {
      lib.jump.current = [];
    };
  });
  const create = directory ? lib.create?.[directory] : undefined;
  let index = 0;
  return (
    <section className="st-library-page ph-no-capture" aria-label={lib.page ?? ""}>
      <header>
        <h2>{lib.page}</h2>
        <small>{entries.length}</small>
        <span className="st-tabbar-spacer" />
        {create && (
          <button
            type="button"
            onClick={() => {
              lib.show(null);
              create();
            }}
          >
            <Plus />
            {directory === "Projects" ? "Open folder" : directory === "Spaces" ? "New Space" : "Add computer"}
          </button>
        )}
        <div className="st-library-switch">
          {(directory ? directories : views).map((t) => (
            <button type="button" key={t} aria-pressed={t === lib.page} onClick={() => lib.show(t)}>
              {t}
            </button>
          ))}
        </div>
      </header>
      <div className="st-library-tools">
        <SidebarSearch value={query} onChange={setQuery} placeholder={"Find " + lib.page?.toLowerCase() + "…"} shortcut="" />
        {!directory && (
          <>
            {lib.selection.kind !== "all" && (
              <button type="button" title={"Limit to " + lib.model.label} onClick={() => setLocal(!local)}>
                {local ? "In " + lib.model.label : "Everywhere"}
                <ChevronDown />
              </button>
            )}
            <Pick
              label="Status"
              value={status}
              values={["All", ...new Set(all.flatMap((e) => (e.status ? [e.status] : [])))]}
              select={setStatus}
            />
            <Pick label="Group" value={by} values={["None", "Status", "Computer", "Type"]} select={setBy} />
          </>
        )}
        <Pick label="Sort" value={sort} values={["Default", "Name"]} select={setSort} />
      </div>
      <div className="st-library-results">
        {directory === "Spaces" && lib.spacesState && lib.spacesState !== "ready" ? (
          <p role="status">
            {lib.spacesState === "loading" ? (
              "Loading Spaces…"
            ) : lib.spacesState === "signed-out" ? (
              "Sign in to sync Spaces."
            ) : (
              <>
                Spaces are unavailable.{" "}
                <button type="button" onClick={lib.retrySpaces}>
                  Retry
                </button>
              </>
            )}
          </p>
        ) : (
          ordered.length === 0 && (
            <p>
              {query || status !== "All"
                ? "No matches. Try another search or filter."
                : "No " + lib.page?.toLowerCase() + " yet."}
            </p>
          )
        )}
        {[...groups].map(([title, items]) => (
          <div key={title}>
            {title && (
              <h3>
                {title} · {items.length}
              </h3>
            )}
            {items.map((e) => {
              const Icon =
                e.kind === "Computers"
                  ? Monitor
                  : e.kind === "Projects"
                    ? Folder
                    : e.kind === "Spaces"
                      ? Layers
                      : e.kind === "Chats"
                        ? MessageSquare
                        : SquareTerminal;
              const n = ++index;
              const menu = e.row ? lib.rowMenu?.(e.row) : e.scope ? lib.scopeMenu?.(e.scope) : null;
              const row = (
                <button
                  type="button"
                  className="st-row"
                  key={e.id}
                  disabled={e.row?.type === "session" && e.row.inert}
                  onClick={e.run}
                >
                  {e.scope ? (
                    <PlaceMark row={e.scope} />
                  ) : e.row?.type === "session" && e.row.session.agent ? (
                    <HerdrAgentMark agent={e.row.session.agent} size={16} />
                  ) : (
                    <Icon />
                  )}
                  <span className="st-library-title">
                    {e.title}
                    {e.detail && <small>{e.detail}</small>}
                  </span>
                  {!directory && <small>{e.kind}</small>}
                  {e.status && <small>{e.status}</small>}
                  {e.row && <Status dot status={e.row.type === "session" ? e.row.session.status : e.row.chat.status} />}
                  {e.scope?.count !== undefined && <small>{e.scope.count}</small>}
                  {lib.quick && n <= 9 && <kbd>{n}</kbd>}
                </button>
              );
              return menu?.length ? (
                <ContextMenu label={e.title} sections={menu} key={e.id}>
                  {row}
                </ContextMenu>
              ) : (
                row
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
