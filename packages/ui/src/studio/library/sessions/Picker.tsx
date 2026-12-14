"use client";

import { ArrowUpRight, Layers, List, Monitor, Plus, Search, X } from "lucide-react";
import { Children, useId, useState, type CSSProperties, type Ref, type ReactNode, type MouseEvent } from "react";
import { Checkbox } from "../../../Checkbox.js";
import { STUDIO_COMPUTER_ICONS } from "../../icon-map.js";
import { STUDIO_SIDEBAR_ALL, studioSidebarV1ScopeKey, type StudioSidebarV1Scope, type StudioSidebarV1ScopeRow } from "../../model/sidebar-v1.js";
import { Cut, Flyout, Icon, PickerList, Row, SpaceMark } from "../ui/index.js";
import { SessionMark } from "./SessionMark.js";
import { directories, filterSessions, sessionEntries, type Directory, type InventorySource, type SessionRow, type View } from "./session-model.js";
import "./picker.css";

export interface LibraryPickerHost extends InventorySource {
  selection: StudioSidebarV1Scope;
  show(page: Directory | View | null): void;
  onSelect(scope: StudioSidebarV1Scope): void;
  choose(row: StudioSidebarV1ScopeRow): void;
  onOpen(row: SessionRow): void;
  create?: Partial<Record<Directory, (anchor: HTMLElement) => void>>;
  /** Hosts may supply the mark from their shared place renderer, including an owner's saved icon. */
  placeMark?(row: StudioSidebarV1ScopeRow): ReactNode;
}

interface FindOptions {
  status?: string;
  computerId?: string;
  addToSpace?: { label: string; memberKeys: readonly string[]; add(row: SessionRow): void };
}

function PlaceMark({ row }: { row: StudioSidebarV1ScopeRow }) {
  if (row.scope.kind === "space") return <SpaceMark space={{ icon: "Layers" }} />;
  if (row.scope.kind === "project") return <span className="st-lib-picker-project" aria-hidden>{Array.from(row.label)[0]?.toLowerCase()}</span>;
  const Mark = row.computer ? STUDIO_COMPUTER_ICONS[row.computer.kind] : row.scope.kind === "all" ? Layers : Monitor;
  return <Mark size={15} aria-hidden />;
}

export function PickerSegments({ children, active, className, label }: {
  children: ReactNode; active?: number; className?: string; label?: string;
}) {
  const count = Children.count(children);
  const position = active !== undefined && active >= 0 ? {
    "--st-lib-segment-active": active, "--st-lib-segment-count": count,
  } as CSSProperties : undefined;
  return <div className={className ? `st-lib-segment ${className}` : "st-lib-segment"}
    role={label ? "group" : undefined} aria-label={label} data-highlight={position ? "" : undefined} style={position}>
    {children}
  </div>;
}

export function PickerSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return <section className="st-lib-sheet st-lib-picker-sheet ph-no-capture">
    <header><h2>{title}</h2><Icon icon={X} label="Close menu" action={onClose} /></header>
    {children}
  </section>;
}

const allComputers: StudioSidebarV1ScopeRow = { key: "all", scope: STUDIO_SIDEBAR_ALL, label: "All computers" };

function PlaceChoices({ lib, directory, query, onQuery, onClose, anchor }: {
  lib: LibraryPickerHost; directory: Directory; query: string; onQuery: (value: string) => void; onClose: () => void; anchor: HTMLElement;
}) {
  const available = lib.scopes[directory];
  const choices = directory === "Computers" && !available.some(row => row.scope.kind === "all") ? [allComputers, ...available] : available;
  const rows = choices.filter(row => row.label.toLowerCase().includes(query.trim().toLowerCase()));
  const add = lib.create?.[directory];
  const display = directory.toLowerCase();
  const heading = directory === "Spaces" ? "Space" : directory === "Projects" ? "project" : "computer";
  return <PickerList key={directory} label="Search places" placeholder={`Find ${display}…`} query={query} onQuery={onQuery}
    controls={<div className="st-lib-picker-actions">
      {add && <Row onClick={() => { onClose(); add(anchor); }}><Plus aria-hidden />New {heading}</Row>}
      <Row onClick={() => { onClose(); lib.show(directory); }}>Manage all {display}<ArrowUpRight aria-hidden /></Row>
    </div>}
    items={rows.map(row => ({ id: row.key, label: row.label, content: <>
      {lib.placeMark?.(row) ?? <PlaceMark row={row} />}
      <Cut>{row.label}</Cut>
      <small>{row.unavailable ? "Unavailable" : row.count ?? row.computer?.meta}</small>
    </> }))}
    empty={<p>No matches.</p>}
    onSelect={id => {
      const row = rows.find(candidate => candidate.key === id);
      if (!row) return;
      onClose();
      if (row.scope.kind === "all") {
        lib.onSelect(row.scope);
        lib.show("All sessions");
      } else lib.choose(row);
    }}
  />;
}

function FindChoices({ lib, options, query, onQuery, onClose }: {
  lib: LibraryPickerHost; options?: FindOptions; query: string; onQuery: (value: string) => void; onClose: () => void;
}) {
  const [working, setWorking] = useState(false);
  const workingId = useId();
  const rows = filterSessions(sessionEntries(lib), {
    query, status: working ? "Working" : options?.status,
    computerId: options?.computerId, exclude: options?.addToSpace?.memberKeys,
  });
  return <PickerList label="Search sessions" placeholder="Search sessions, projects, computers, accounts…" query={query} onQuery={onQuery}
    controls={options?.addToSpace && <div className="st-lib-picker-check">
      <Checkbox id={workingId} tone="studio" checked={working} onCheckedChange={value => setWorking(value === true)} />
      <label htmlFor={workingId}>Only working sessions</label>
    </div>}
    items={rows.map(entry => ({ id: entry.row.key, label: entry.title, disabled: entry.row.type === "session" && entry.row.inert, content: <>
      <SessionMark driver={entry.driver} label={entry.harness} terminal={entry.kind === "Terminals"} size={17} />
      <Cut>{entry.title}<small>{entry.detail}</small></Cut>
      <small>{entry.status}</small>
    </> }))}
    empty={<p>No matching sessions. Try a different search or filter.</p>}
    onSelect={id => {
      const entry = rows.find(candidate => candidate.row.key === id);
      if (!entry || entry.row.type === "session" && entry.row.inert) return;
      onClose();
      if (options?.addToSpace) options.addToSpace.add(entry.row);
      else {
        lib.show(null);
        lib.onOpen(entry.row);
      }
    }}
  />;
}

type PickerMode = Directory | "Find";

function PickerMenu({ lib, anchor, open, onClose, initial, options }: {
  lib: LibraryPickerHost; anchor: HTMLElement; open: boolean; onClose: () => void; initial: PickerMode; options?: FindOptions;
}) {
  const [mode, setMode] = useState<PickerMode>(initial);
  const [query, setQuery] = useState("");
  const title = mode !== "Find" ? "Go to" : options?.addToSpace ? `Add a tab to ${options.addToSpace.label}` : options?.status ?? "Find a session";
  const switchTo = (next: PickerMode, event: MouseEvent<HTMLButtonElement>) => {
    setMode(next);
    setQuery("");
    const sheet = event.currentTarget.closest(".st-lib-picker-sheet");
    queueMicrotask(() => sheet?.querySelector<HTMLInputElement>("input[type=search]")?.focus({ preventScroll: true }));
  };
  return <Flyout anchor={anchor} open={open} label={title} onClose={onClose} className="st-lib-picker">
    <PickerSheet title={title} onClose={onClose}>
      {!options?.status && !options?.addToSpace && <PickerSegments active={mode === "Find" ? undefined : directories.indexOf(mode)} label="Go to collection">
        {directories.map(name => <Row key={name} aria-pressed={mode === name} onClick={event => switchTo(name, event)}>{name}</Row>)}
      </PickerSegments>}
      {mode === "Find" ? <FindChoices lib={lib} options={options} query={query} onQuery={setQuery} onClose={onClose} />
        : <PlaceChoices lib={lib} anchor={anchor} directory={mode} query={query} onQuery={setQuery} onClose={onClose} />}
    </PickerSheet>
  </Flyout>;
}

/** Mount beside an existing top-bar or directory trigger. */
export function LibraryGoTo({ lib, anchor, initialDirectory, open = true, onClose }: {
  lib: LibraryPickerHost; anchor: HTMLElement; initialDirectory?: Directory; open?: boolean; onClose: () => void;
}) {
  const directory = initialDirectory ?? (lib.selection.kind === "computer" ? "Computers" : lib.selection.kind === "space" ? "Spaces" : "Projects");
  return <PickerMenu lib={lib} anchor={anchor} initial={directory} open={open} onClose={onClose} />;
}

export function LibraryPicker({ lib, initialDirectory, buttonRef }: {
  lib: LibraryPickerHost; initialDirectory?: Directory; buttonRef?: Ref<HTMLButtonElement>;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [visit, setVisit] = useState(0);
  return <>
    <Icon ref={buttonRef} icon={Plus} label="Open place" aria-haspopup="dialog" aria-expanded={open} onClick={event => {
      setAnchor(event.currentTarget);
      if (!open) setVisit(previous => previous + 1);
      setOpen(!open);
    }} />
    {anchor && <LibraryGoTo key={visit} lib={lib} anchor={anchor} initialDirectory={initialDirectory} open={open} onClose={() => setOpen(false)} />}
  </>;
}

/** Mount on the Library row. The key handler can click buttonRef.current to use the same anchored flow. */
export function LibrarySearch({ lib, buttonRef, compact = false, ...options }: FindOptions & {
  lib: LibraryPickerHost; buttonRef?: Ref<HTMLButtonElement>; compact?: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [visit, setVisit] = useState(0);
  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    setAnchor(event.currentTarget);
    if (!open) setVisit(previous => previous + 1);
    setOpen(!open);
  };
  return <>
    {compact
      ? <Icon ref={buttonRef} icon={List} label="Find any session" aria-haspopup="dialog" aria-expanded={open} onClick={toggle} />
      : <Row ref={buttonRef} className="st-lib-search-studio" aria-keyshortcuts="Meta+K Control+K"
          aria-haspopup="dialog" aria-expanded={open} onClick={toggle}><Search aria-hidden />Search Studio<kbd>⌘K</kbd></Row>}
    {anchor && <PickerMenu key={visit} lib={lib} anchor={anchor} initial="Find" open={open} onClose={() => setOpen(false)} options={options} />}
  </>;
}

/** The same find flow for a contextual trigger, such as a status count or Add tabs to Space. */
export function LibraryFind({ lib, anchor, open = true, onClose, ...options }: FindOptions & {
  lib: LibraryPickerHost; anchor: HTMLElement; open?: boolean; onClose: () => void;
}) {
  return <PickerMenu lib={lib} anchor={anchor} initial="Find" open={open} onClose={onClose} options={options} />;
}
