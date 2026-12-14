"use client";

import { ArrowUpDown, ChevronDown, ChevronRight, Layers, ListFilter, Plus, Search } from "lucide-react";
import { Fragment, useLayoutEffect, useMemo, useState, type Key, type ReactElement } from "react";
import { studioSidebarV1ScopeKey, type StudioSidebarV1Scope } from "../../model/sidebar-v1.js";
import { Choice, ContextMenu, Cut, Icon, Menu, Row, State } from "../ui/index.js";
import type { MenuSection } from "../../shell/Menu.js";
import { SessionMark } from "./SessionMark.js";
import { PickerSegments } from "./Picker.js";
import { Elapsed } from "./Usage.js";
import { browseSessions, groupings, sessionEntries, sorts, statuses, views,
  type Group, type InventorySource, type SessionEntry, type SessionRow, type Sort, type View } from "./session-model.js";
import "./sessions.css";

export interface SessionPageHost extends InventorySource {
  page: string | null;
  show(page: View | null): void;
  onSelect(scope: StudioSidebarV1Scope): void;
  onOpen(row: SessionRow): void;
  onNew(): void;
  onNewChat?(): void;
  newMenu?: readonly MenuSection[];
  onNewSession?(anchor: HTMLElement): void;
  quick?: boolean;
  jump?: { current: Array<() => void> };
  rowMenu?(row: SessionRow): readonly MenuSection[];
  wrapRow?(row: SessionRow, content: ReactElement): ReactElement;
}

function sessionLine({ entry, number, onOpen, metered, key }: {
  entry: SessionEntry; number?: number; onOpen: () => void; metered: boolean; key: Key;
}) {
  const status = entry.status;
  return <Row key={key} className="st-lib-session-line" disabled={entry.row.type === "session" && entry.row.inert}
    title={`${entry.title} · ${status}${entry.computer ? ` · ${entry.computer}` : ""}`} onClick={onOpen}>
    <span className="st-lib-session-identity">
      <SessionMark driver={entry.driver} label={entry.harness} terminal={entry.kind === "Terminals"} />
      <Cut>{entry.title}<small>{entry.detail}</small></Cut>
    </span>
    {metered && <>
      <Cut className="st-lib-session-harness">
        {entry.harness}
        {entry.kind !== "Terminals" && (entry.account || entry.kind === "Chats") && <small>{entry.account ?? "Chat"}</small>}
      </Cut>
      <span className="st-lib-session-time"><Elapsed usage={entry.usage} /></span>
      <span className="st-lib-session-tokens" title={entry.usage.totalTokens == null ? "No token count reported" : undefined}>
        {entry.usage.totalTokens?.toLocaleString() ?? "—"}
      </span>
    </>}
    <span className="st-lib-session-status">{status}</span>
    {number ? <kbd>{number}</kbd> : <State status={status === "No status" ? "Idle" : status} />}
  </Row>;
}

const sortOptions = sorts.map(id => ({ id, text: id }));
const groupOptions = groupings.map(id => ({ id, text: id }));
const statusOptions = [{ id: "", text: "All statuses" }, ...statuses.map(id => ({ id, text: id }))];
const openable = ({ row }: SessionEntry) => row.type !== "session" || !row.inert;

export function LibrarySessionsPage({ lib }: { lib: SessionPageHost }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [group, setGroup] = useState<Group>("Status");
  const [sort, setSort] = useState<Sort>("Recent");
  const [scope, setScope] = useState("");
  const [fold, setFold] = useState<string[]>([]);

  const places = [...lib.scopes.Spaces, ...lib.scopes.Computers.filter(row => row.scope.kind !== "all"), ...lib.scopes.Projects];
  const place = places.find(row => studioSidebarV1ScopeKey(row.scope) === scope);
  const view = views.find(v => v === lib.page) ?? "All sessions";
  const entries = useMemo(() => sessionEntries(lib, place?.scope), [lib, place?.scope]);
  const groups = useMemo(() => browseSessions(entries, { view, query, status, group, sort }), [entries, view, query, status, group, sort]);
  const shown = groups.flatMap(({ label, entries }) => fold.includes(label) ? [] : entries.filter(openable));
  const numbered = lib.quick ? shown.slice(0, 9) : [];
  const title = view === "All sessions" ? "Sessions" : view;
  const metered = view !== "Terminals";
  const open = (entry: SessionEntry) => {
    lib.show(null);
    lib.onOpen(entry.row);
  };

  useLayoutEffect(() => {
    if (!lib.jump) return;
    const jump = lib.jump;
    jump.current = shown.slice(0, 9).map(entry => () => open(entry));
    return () => { jump.current = []; };
  });

  function selectScope(id: string) {
    setScope(id);
    setFold([]);
    const next = places.find(row => studioSidebarV1ScopeKey(row.scope) === id);
    if (next) lib.onSelect(next.scope);
  }

  return <section className="st-lib-sessions ph-no-capture" aria-label={title} data-metered={metered || undefined}>
    <header className="st-lib-session-heading">
      <h2>{title}</h2>
      <small>{groups.reduce((total, item) => total + item.entries.length, 0)}</small>
      <Choice label="Session scope" compact value={place ? scope : ""} onChange={selectScope}
        options={[{ id: "", text: "Everywhere" }, ...places.map(row => ({
          id: studioSidebarV1ScopeKey(row.scope),
          text: `${row.scope.kind === "space" ? "Space" : row.scope.kind === "project" ? "Project" : "Computer"} · ${row.label}`,
        }))]} display={place?.label ?? "Everywhere"} />
      {lib.onNewSession ? <Icon icon={Plus} label="New session" onClick={event => lib.onNewSession?.(event.currentTarget)} />
        : <Menu label="New session" trigger={<Icon icon={Plus} label="New session" />} sections={lib.newMenu ?? [{ id: "session", items: [
          ...(lib.onNewChat ? [{ id: "chat", label: "New chat", onSelect: lib.onNewChat }] : []),
          { id: "terminal", label: "New terminal", onSelect: lib.onNew },
        ] }]} />}
    </header>
    <PickerSegments className="st-lib-session-views" label="Session type" active={views.indexOf(view)}>
      {views.map((value, i) => <Row key={value} aria-pressed={view === value} aria-keyshortcuts={`Meta+Alt+${i + 1}`}
        onClick={() => lib.show(value)}>{i === 0 ? "All" : value}</Row>)}
    </PickerSegments>
    <form className="st-lib-session-find" onSubmit={event => { event.preventDefault(); if (shown[0]) open(shown[0]); }}>
      <label className="st-lib-search">
        <Search size={16} aria-hidden />
        <input type="search" aria-label="Filter sessions" placeholder={`Find ${title.toLowerCase()}…`} value={query} onChange={event => setQuery(event.target.value)} />
      </label>
    </form>
    <div className="st-lib-session-filters">
      <Choice label="Filter" compact icon={ListFilter} value={status} options={statusOptions} onChange={setStatus} display={status || "Filter"} />
      <Choice label="Group by" compact icon={Layers} value={group} options={groupOptions} onChange={setGroup} display={`Group by · ${group}`} />
      <Choice label="Sort by" compact icon={ArrowUpDown} value={sort} options={sortOptions} onChange={setSort} display={`Sort by · ${sort}`} />
    </div>
    <div className="st-lib-session-results" key={JSON.stringify([view, query, status, group, sort, scope])}>
      {metered && <div className="st-lib-session-line st-lib-session-columns">
        <span>Session</span><span className="st-lib-session-harness">Harness</span>
        <span className="st-lib-session-time">Active time</span><span className="st-lib-session-tokens">Tokens</span><span className="st-lib-session-status">Status</span>
      </div>}
      {groups.map(({ label, entries }) => {
        const expanded = !fold.includes(label);
        return <section key={label}>
          <Row className="st-lib-session-group" aria-label={`${label} ${entries.length}`} aria-expanded={expanded}
            onClick={() => setFold(previous => previous.includes(label) ? previous.filter(key => key !== label) : [...previous, label])}>
            {expanded ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
            {label}<small>{entries.length}</small>
          </Row>
          {expanded && entries.map(entry => {
            const index = numbered.indexOf(entry);
            const line = sessionLine({ entry, key: entry.row.key, onOpen: () => open(entry), metered, number: index < 0 ? undefined : index + 1 });
            if (lib.wrapRow) return <Fragment key={entry.row.key}>{lib.wrapRow(entry.row, line)}</Fragment>;
            const menu = lib.rowMenu?.(entry.row);
            return menu?.length
              ? <ContextMenu key={entry.row.key} label={entry.title} sections={menu}>{line}</ContextMenu>
              : line;
          })}
        </section>;
      })}
      {!groups.length && <div className="st-lib-session-empty">
        No matches in {place?.label ?? "all sessions"}.
        <Row onClick={() => { setQuery(""); setStatus(""); selectScope(""); lib.show("All sessions"); }}>Show all sessions</Row>
      </div>}
    </div>
  </section>;
}
