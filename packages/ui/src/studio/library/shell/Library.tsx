"use client";

import { ArrowUpRight, ChevronDown, ChevronRight, LayoutList, MessageSquare, Plus, Search, SquareTerminal } from "lucide-react";
import { useId, useState, type MouseEvent, type ReactNode, type Ref } from "react";
import { ContextMenu, Cut, Icon, Row, TabStrip } from "../ui";
import type { TabItem } from "../ui";
import type { MenuSection } from "../../shell/Menu";
import { domain, type Directory } from "./nav";
import { newPlaceLabels, placeId, PlaceContents, type PlaceRow, type PlacesByDirectory } from "./Places";

export interface LibrarySidebarProps {
  scopes: PlacesByDirectory;
  activePlace?: PlaceRow;
  selected?: string;
  sessionCount: number;
  allSessions: boolean;
  onAllSessions: () => void;
  onChoose: (row: PlaceRow) => void;
  onCreate: (directory: Directory, anchor: HTMLElement) => void;
  onDirectory: (directory: Directory) => void;
  onSearch: (anchor: HTMLElement) => void;
  onNewSession: (anchor: HTMLElement) => void;
  onNewChat: () => void;
  onNewTerminal: () => void;
  onOverview: () => void;
  searchRef: Ref<HTMLButtonElement>;
  sessionTabs: readonly TabItem[];
  modifier: string;
  showHints?: boolean;
  detached?: boolean;
  browser?: boolean;
  onMoveSession: (id: string, dest: string) => void;
  sidebarExtra?: ReactNode;
  scopeMenu?: (row: PlaceRow) => readonly MenuSection[];
}

export function Library({ scopes, activePlace, selected, sessionCount, allSessions, onAllSessions, onChoose, onCreate,
  onSearch, onNewSession, onNewChat, onNewTerminal, onOverview, searchRef, sessionTabs, modifier, showHints, detached, onDirectory,
  browser, onMoveSession, sidebarExtra, scopeMenu }: LibrarySidebarProps) {
  const [folded, setFolded] = useState<Partial<Record<Directory, boolean>>>({});
  const emptyHeading = useId();
  const scope = activePlace?.label ?? "All computers";
  const scopedEmpty = activePlace?.scope.kind === "computer" && sessionTabs.length === 0;
  const starts = <div className="st-lib-quick-starts" aria-label={`Start in ${scope}`}>
    <Row onClick={onNewChat}><MessageSquare />New chat <kbd aria-hidden>{browser ? "⌥⇧" : "⌘"}N</kbd></Row>
    <Row onClick={onNewTerminal}><SquareTerminal />New terminal <kbd aria-hidden>{browser ? "⌥⇧" : "⌘"}T</kbd></Row>
  </div>;
  const activate = (event: MouseEvent<HTMLButtonElement>) => onSearch(event.currentTarget);
  return <>
    {!detached && <>
      <Row ref={searchRef} className="st-lib-sidebar-search" onClick={activate}><Search /><Cut>Search Studio</Cut><kbd>⌘K</kbd></Row>
      <Row className="st-lib-all-sessions" data-active={allSessions || undefined} aria-current={allSessions ? "page" : undefined} onClick={onAllSessions}>
        <LayoutList /><Cut>All sessions</Cut><small>{sessionCount}</small>
      </Row>
      <section className="st-lib-library-groups" aria-label="Sidebar scopes">
        {domain.map(directory => {
          const Chevron = folded[directory] ? ChevronRight : ChevronDown;
          return <section className="st-lib-place-group" key={directory} aria-label={directory}>
            <div className="st-lib-group-title">
              <Row onClick={() => setFolded(current => ({ ...current, [directory]: !current[directory] }))}
                aria-expanded={!folded[directory]}><Chevron />{directory}</Row>
              <Icon label={`Manage ${directory.toLowerCase()}`} icon={ArrowUpRight} action={() => onDirectory(directory)} />
              <Icon label={newPlaceLabels[directory]} icon={Plus} onClick={event => onCreate(directory, event.currentTarget)} />
            </div>
            {!folded[directory] && scopes[directory].map(row => {
              const current = placeId(row) === selected && !allSessions;
              const menu = scopeMenu?.(row);
              const computerId = row.scope.kind === "space" ? row.scope.computerId : undefined;
              const computer = scopes.Computers.find(place => place.scope.id === computerId)?.label;
              const cell = <Row className="st-lib-place" key={placeId(row)} aria-current={current ? "page" : undefined}
                data-active={current || undefined} aria-label={row.label} aria-description={computer}
                data-place-key={placeId(row)} onClick={() => onChoose(row)} title={row.label}>
                <PlaceContents row={row} current={current} owner={placeId(row) === (activePlace && placeId(activePlace))} />
              </Row>;
              return menu?.length ? <ContextMenu key={placeId(row)} label={row.label} sections={menu}>{cell}</ContextMenu> : cell;
            })}
          </section>;
        })}
      </section>
    </>}
    {sidebarExtra ?? <>
      <div className="st-lib-tab-owner">
        <Row onClick={onOverview} title={`Show ${scope}`} className="st-lib-cut">Tabs · {scope}</Row>
        <small>{sessionTabs.length}</small>
        <span className="st-lib-spacer" />
        <Icon label={`New tab in ${scope}`} icon={Plus} onClick={event => onNewSession(event.currentTarget)} />
      </div>
      {sessionTabs.length
        ? <TabStrip label="Session tabs" items={sessionTabs} orientation="vertical" modifier={modifier}
          hintKind={detached ? "place" : "session"} showHints={showHints} onMoveTab={onMoveSession} />
        : scopedEmpty ? <section className="st-lib-sidebar-empty" aria-labelledby={emptyHeading}>
          <SquareTerminal size={19} aria-hidden />
          <h2 id={emptyHeading}>No sessions yet</h2>
          <p>Start a session on {scope}.</p>
          {starts}
        </section> : <Row onClick={event => onSearch(event.currentTarget)}>Open a session…</Row>}
      {!scopedEmpty && starts}
    </>}
  </>;
}
