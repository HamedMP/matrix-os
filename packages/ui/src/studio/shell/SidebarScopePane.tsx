import { useLibrary } from "./LibraryContext.js";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Layers, ArrowUpRight, Bookmark, ChevronDown, Folder, Palette, Plus, Terminal } from "lucide-react";
import { Button } from "../../Button.js";
import { STUDIO_COMPUTER_ICONS } from "../icon-map.js";
import {
  studioSidebarV1ScopeKey, type StudioSidebarV1Model, type StudioSidebarV1Scope, type StudioSidebarV1ScopeRow,
} from "../model/sidebar-v1.js";
import { IconButton } from "../primitives/IconButton.js";
import { ComputerMark } from "../primitives/ComputerMark.js";
import { computerIdentityStore, useComputerIdentityState } from "../computers/computer-identity-store.js";
import { ContextMenu, type MenuEntry, type MenuSection } from "./Menu.js";
import { Status } from "../primitives/Status.js";
import { statusLabel } from "../primitives/primitive-model.js";
import type { StudioSidebarV1Tab } from "../model/sidebar-v1-tabs.js";
import { EmptyState } from "./EmptyState.js";
import type { SidebarTreeProps } from "./SidebarTree.js";

export interface StudioSidebarV1Props {
  model: StudioSidebarV1Model;
  selection: StudioSidebarV1Scope;
  onSelect: (scope: StudioSidebarV1Scope) => void;
  onPinScope?: (scope: StudioSidebarV1Scope, pinned: boolean) => void;
}

type ScopePaneProps = StudioSidebarV1Props & Pick<SidebarTreeProps, "onOpenScope" | "canOpenScope"> & {
  query?: string;
  clearQuery?: () => void;
  onAddComputer?: () => void;
  onAddProject?: () => void;
  onOpenTerminalInTab?: SidebarTreeProps["onOpenTerminalInTab"];
  wrapRow?: SidebarTreeProps["wrapRow"];
  rowActions?: (row: StudioSidebarV1ScopeRow) => ReactNode;
  /** Host items for a row's right-click menu, after the built-in Customize, Open in tab and Pin. */
  rowMenu?: (row: StudioSidebarV1ScopeRow) => readonly MenuSection[] | null;
};

const SECTION_LABEL = { spaces:"Spaces", pinned: "Pinned", computers: "Computers", projects: "Projects" } as const;

export function SidebarScopePane({ query = "", clearQuery, model, selection, onSelect, onPinScope, onOpenScope, canOpenScope, onAddComputer, onAddProject, onOpenTerminalInTab, wrapRow, rowActions, rowMenu }: ScopePaneProps) {
  const library=useLibrary();
  const identities = useComputerIdentityState();
  const [expansion, setExpansion] = useState<Readonly<Record<string, boolean>>>({});
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const pinTrigger = useRef<{ button: HTMLButtonElement; scopeKey: string } | null>(null);
  const selectedKey = studioSidebarV1ScopeKey(selection);
  const buttons = () => [...(region.current?.querySelectorAll<HTMLButtonElement>("[data-scope-row]") ?? [])];
  const toggle = (key: string, expanded: boolean) => setExpansion((current) => ({ ...current, [key]: expanded }));

  // Removing the focused pin can remove its entire occurrence. Return to the live occurrence if it is visible.
  useLayoutEffect(() => {
    const trigger = pinTrigger.current;
    if (!trigger || trigger.button.isConnected) return;
    pinTrigger.current = null;
    if (document.activeElement !== document.body) return;
    const rows = [...(region.current?.querySelectorAll<HTMLButtonElement>("[data-scope-row]") ?? [])];
    const target = rows.find((button) => button.dataset.scopeIdentity === trigger.scopeKey) ?? rows[0] ?? region.current;
    target?.focus();
  }, [model]);

  const isExpanded = (row: StudioSidebarV1ScopeRow) => expansion[row.key]
    ?? (row.scope.kind !== "space" && row.scope.kind !== "computer");
  const tabKeyFor = (parent: string, key: string) => JSON.stringify([parent, key]);
  const visible = (rows: readonly StudioSidebarV1ScopeRow[]): string[] => rows.flatMap((row) => [row.key, ...(isExpanded(row) ? [
    ...visible(row.children ?? []), ...(row.tabs ?? []).flatMap((tab) => {
      const key = tabKeyFor(row.key, tab.key);
      return expansion[key] ? [key, ...tab.rows.map((pane) => tabKeyFor(key, pane.key))] : [key];
    }),
  ] : [])]);
  const term = query.trim().toLowerCase();
  const matches = (row: StudioSidebarV1ScopeRow) => [row.label, row.path, row.computer?.meta]
    .some(text => text?.toLowerCase().includes(term));
  const activeSections: {id:keyof typeof SECTION_LABEL;rows:StudioSidebarV1ScopeRow[];collapsed?:boolean}[] =
    model.sections.filter(section => section.id !== "pinned" || section.rows.length > 0).map(section => {
      if (!library) return section;
      const rows = section.rows.filter((row, i) => {
        if (section.id === "computers" && row.scope.kind === "space") return false;
        if (term) return matches(row);
        return section.id !== "projects" || i < 2 || row.pinned || studioSidebarV1ScopeKey(row.scope) === selectedKey;
      });
      return {...section, rows};
    });
  if (library) activeSections.push({
    id:"spaces",
    rows:library.scopes.Spaces.filter((row,i) => term ? matches(row) :
      i < 3 || row.pinned || studioSidebarV1ScopeKey(row.scope) === selectedKey || (library.hint==="space" && i < 9))
      .map(row=>({...row,key:"library:"+row.key})),
  });
  const sections = term ? activeSections.filter(section => section.rows.length) : activeSections;
  const sectionOpen = (section: typeof activeSections[number]) =>
    term ? expansion["search:"+section.id] ?? true : expansion[section.id] ?? !section.collapsed;
  const available = sections.flatMap(section => sectionOpen(section) ? visible(section.rows) : []);
  const tabKey = focusKey && available.includes(focusKey) ? focusKey : available[0];

  const keyDown = (event: KeyboardEvent<HTMLButtonElement>, key: string, expandable: boolean, expanded: boolean, parent: string | null) => {
    const entries = buttons();
    const i = entries.indexOf(event.currentTarget);
    let next: HTMLButtonElement | undefined;
    switch (event.key) {
      case "ArrowUp": next = entries[Math.max(0, i - 1)]; break;
      case "ArrowDown": next = entries[Math.min(i + 1, entries.length - 1)]; break;
      case "Home": next = entries[0]; break;
      case "End": next = entries.at(-1); break;
      case "ArrowLeft":
        if (expanded) toggle(key, false);
        else next = entries.find((button) => button.dataset.scopeRow === parent);
        break;
      case "ArrowRight":
        if (expanded) next = entries[i + 1];
        else if (expandable) toggle(key, true);
        break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    next?.focus();
  };

  const renderTab = (tab: StudioSidebarV1Tab, parent: string): ReactNode => {
    const key = tabKeyFor(parent, tab.key);
    const [row] = tab.rows;
    const expandable = tab.rows.length > 1;
    const expanded = expandable && expansion[key] === true;
    const accessibleName = tab.label || `${expandable ? "Expand tab" : "Open terminal"} ${row?.session.id ?? ""}`;
    const button = (
      <button type="button" className="st-row st-v1-scope" data-studio-nav="" data-scope-row={key} tabIndex={key === tabKey ? 0 : -1}
          aria-expanded={expandable ? expanded : undefined} aria-label={accessibleName} aria-description={statusLabel(tab.status)} title={expandable && tab.label ? tab.label : row?.session.id ?? tab.label}
          onFocus={() => setFocusKey(key)} onKeyDown={(event) => keyDown(event, key, expandable, expanded, parent)}
          onClick={() => { if (expandable) toggle(key, !expanded); else if (row) onOpenTerminalInTab?.(row); }}>
          {expandable ? <ChevronDown className="st-v1-chevron" data-expanded={expanded} aria-hidden /> : <Terminal aria-hidden />}
          <span className="st-v1-scope-name">{tab.label}</span>
          <span className="st-v1-scope-spacer" />
          <Status status={tab.status} dot />
      </button>
    );
    return (
      <li key={key}>
        {row && !expandable && wrapRow ? wrapRow(row, button) : button}
        {expanded ? <ul>{tab.rows.map((pane, index) => renderTab({ key: pane.key, label: pane.session.title === pane.session.id ? "" : `${pane.session.title} · ${index + 1}`,
          status: pane.session.status, rows: [pane],
        }, key))}</ul> : null}
      </li>
    );
  };

  /** The right-click menu: Customize (computers), Open in tab, Pin, then the host's items. */
  const scopeMenu = (row: StudioSidebarV1ScopeRow): MenuSection[] => {
    const { scope } = row;
    if (scope.kind === "all") return [];
    const items: MenuEntry[] = [];
    if (scope.kind === "computer" && computerIdentityStore.editable(scope.id)) {
      items.push({ id: "customize", label: "Change icon, colour and name…", icon: Palette, onSelect: () => computerIdentityStore.open(scope.id, row.label) });
    }
    if (onOpenScope && !(scope.kind === "space" && /^(workspace|unsorted):/.test(scope.id)) && (canOpenScope?.(scope) ?? true)) {
      items.push({ id: "open-tab", label: "Open in tab", icon: ArrowUpRight, onSelect: () => {library?.keep();onOpenScope(scope);} });
    }
    if (onPinScope) items.push({ id: "pin", label: row.pinned ? "Unpin" : "Pin", icon: Bookmark, onSelect: () => onPinScope(scope, !row.pinned) });
    const sections: MenuSection[] = items.length ? [{ id: "scope", items }] : [];
    return [...sections, ...(rowMenu?.(row) ?? [])];
  };

  const renderRow = (row: StudioSidebarV1ScopeRow, parent: string | null): ReactNode => {
    const scope = row.scope;
    const identity = studioSidebarV1ScopeKey(scope);
    const selected = !library?.page && identity === selectedKey;
    const expandable = Boolean(row.children?.length || row.tabs?.length);
    const expanded = expandable && isExpanded(row);
    const Computer = row.computer && STUDIO_COMPUTER_ICONS[row.computer.kind];
    // Hamed 2026-12-13: a computer the owner customized shows its own icon and colour; others keep the kind mark.
    const custom = scope.kind === "computer" ? computerIdentityStore.stored([scope.id], identities.entries).get(scope.id) : undefined;
    const menu = scopeMenu(row);
    const wrap = (
        <div className="st-v1-scope-wrap" data-selected={selected}>
          {expandable ? <button type="button" className="st-v1-disclosure" tabIndex={-1}
            aria-label={`${expanded ? "Collapse" : "Expand"} ${row.label}`} aria-expanded={expanded}
            onClick={() => toggle(row.key, !expanded)}>
            <ChevronDown className="st-v1-chevron" data-expanded={expanded} aria-hidden />
          </button> : <span className="st-v1-disclosure" />}
          <button type="button" className="st-row st-v1-scope" data-studio-nav="" data-scope-row={row.key} data-scope-identity={identity}
            aria-label={library && scope.kind==="all" ? "All computers" : row.unavailable ? `${row.label}, computer unavailable` : row.label} title={row.path || row.label}
            aria-description={row.status ? statusLabel(row.status) : undefined}
            data-dim={row.unavailable ? "true" : undefined} aria-pressed={selected} aria-expanded={expandable ? expanded : undefined}
            tabIndex={row.key === tabKey ? 0 : -1} onFocus={() => setFocusKey(row.key)} onKeyDown={(event) => keyDown(event, row.key, expandable, expanded, parent)}
            onClick={() => {
              if (!library) return onSelect(scope);
              if (query) clearQuery?.();
              library.choose(row);
            }}>
            {library && scope.kind==="all"? <Layers aria-hidden/>: library && scope.kind==="project"?<span className="st-library-monogram" aria-hidden>{Array.from(row.label)[0]}</span>: library && scope.kind==="space"?<Layers className="st-library-space st-space-square" data-color={row.color} aria-hidden/>:custom ? <ComputerMark identity={custom} />
              : Computer && row.computer ? <span className="st-v1-computer-mark" data-kind={row.computer.kind}><Computer aria-hidden /></span>
              : scope.kind === "project" ? <Folder aria-hidden /> : scope.kind === "space" ? <span className="st-v1-space-dot" data-color={row.color} /> : null}
            <span className="st-v1-scope-name">{library && scope.kind==="all"?"All computers":row.label}</span>
            {row.computer ? <span role="img" aria-label={row.computer.connection} className="st-v1-online" data-connection={row.computer.connection} /> : null}
            {!library && (row.unavailable || row.path || row.computer?.meta) ? <span className="st-v1-meta">{row.unavailable ? "Computer unavailable" : row.path || row.computer?.meta}</span> : null}
            <span className="st-v1-scope-spacer" />
            {row.pinned ? <Bookmark className="st-v1-pin-mark" data-pin-mark="" aria-hidden fill="currentColor" /> : null}
            {row.status ? <Status status={row.status} dot /> : null}
            {library && !parent && ((scope.kind==="computer" && library.hint==="computer") || (scope.kind==="space" && library.hint==="space")) ?
              <kbd>{(scope.kind==="computer"?library.scopes.Computers:library.scopes.Spaces).slice(0,9).findIndex(entry=>entry.scope.id===scope.id)+1||null}</kbd>
              : library?.page && identity===selectedKey && scope.kind!=="all"?<small className="st-library-owner">Tabs</small>
              : library && (scope.kind === "all" || row.computer) ? <span className="st-row-meta">
                  {scope.kind === "all" ? (row.running ?? 0) + " running"
                    : row.computer?.connection !== "connected" ? row.computer?.connection
                    : row.running ? row.running + " running"
                    : row.computer.kind === "local" ? "Local" : row.computer.kind === "ssh" ? "SSH" : row.computer.meta || "Cloud"}
                </span>
              : row.count !== undefined ? <span className="st-row-meta">{row.count}</span> : null}
          </button>
          {scope.kind !== "all" ? (
            <div className="st-v1-scope-actions">
              {onOpenScope && !(scope.kind === "space" && /^(workspace|unsorted):/.test(scope.id)) && (canOpenScope?.(scope) ?? true)
                ? <IconButton icon={ArrowUpRight} label={`Open ${row.label} in tab`} onClick={() => {library?.keep();onOpenScope(scope);}} /> : null}
              {rowActions?.(row)}
              {onPinScope ? <button type="button" className="st-icon-btn" data-size="sm" aria-pressed={Boolean(row.pinned)}
                aria-label={`${row.pinned ? "Unpin" : "Pin"} ${row.label}`}
                onClick={(event) => {
                  pinTrigger.current = { button: event.currentTarget, scopeKey: identity };
                  onPinScope(scope, !row.pinned);
                }}><Bookmark aria-hidden fill={row.pinned ? "currentColor" : "none"} /></button> : null}
            </div>
          ) : null}
        </div>
    );
    return (
      <li key={row.key}>
        {menu.length ? <ContextMenu label={row.label} sections={menu}>{wrap}</ContextMenu> : wrap}
        {expanded ? <ul>{row.children?.map((child) => renderRow(child, row.key))}{row.tabs?.map((tab) => renderTab(tab, row.key))}</ul> : null}
      </li>
    );
  };

  return (
    <div className="st-v1-scopes" role="region" aria-label="Sidebar scopes" ref={region} tabIndex={-1}>
      {sections.map((section) => {
        const expanded = sectionOpen(section);
        const projects = section.id === "projects";
        const directory=section.id==="pinned"?null:SECTION_LABEL[section.id];
        const rows = expanded && section.rows.length > 0 ? <ul>{section.rows.map((row) => renderRow(row, null))}</ul> : null;
        return (
          <section key={section.id} data-current={directory && library?.page===directory || undefined} className="st-v1-section" data-section={section.id} aria-label={SECTION_LABEL[section.id]}>
            <div className="st-v1-section-header">
              <button type="button" aria-expanded={expanded} onClick={() => toggle(term ? "search:"+section.id : section.id, !expanded)}>
                <ChevronDown className="st-v1-chevron" data-expanded={expanded} aria-hidden />{SECTION_LABEL[section.id]}{library && section.id==="computers" && <small aria-hidden>{library.scopes.Computers.length}</small>}
              </button>
              {library && directory ? <>
                <span className="st-v1-section-line"/>
                {library.hint && library.keys[library.hint]===library.keys.directory && <kbd aria-hidden>{directory[0]}</kbd>}
                <IconButton icon={ArrowUpRight} label={"View all "+directory} onClick={()=>library.show(directory)}/>
                {library.create?.[directory] && <IconButton icon={Plus} label={projects?"Open folder…":section.id==="spaces"?"New Space":"Add a computer"} onClick={()=>library.create?.[directory]?.()}/>}
              </>:projects ? (
                <IconButton className="st-v1-projects-open" icon={Plus} label="Open folder…" disabled={!onAddProject} onClick={onAddProject} />
              ) : (
                <>
                  <span className="st-v1-section-line" />
                  {section.id === "computers" && onAddComputer ? <IconButton icon={Plus} label="Add a computer" onClick={onAddComputer} /> : null}
                </>
              )}
            </div>
            {section.id === "spaces" && expanded && library && !term && (
              library.spacesState === "unavailable" ? (
                <div className="st-library-notice">
                  <span role="status">Spaces unavailable</span>
                  {library.retrySpaces && <Button tone="studio" variant="ghost" size="sm" onClick={library.retrySpaces}>Retry</Button>}
                </div>
              ) : library.spacesState === "loading" && !rows ? <span className="st-library-notice" role="status">Loading Spaces…</span>
                : !rows && library.create?.Spaces ? <button type="button" className="st-row" onClick={library.create.Spaces}><Plus aria-hidden/>Create your first Space</button> : null
            )}
            {projects && expanded ? (
              <div className="st-v1-projects-list" data-library={library ? "" : undefined}>
                {rows ?? <EmptyState
                  title="Open a folder to make it a project"
                  description="Keep a folder’s tabs and agents together."
                  actions={<Button tone="studio" variant="outline" size="sm" disabled={!onAddProject} onClick={onAddProject}>
                    <Folder aria-hidden strokeWidth={1.75} />Open folder…
                  </Button>} />}
              </div>
            ) : rows}
          </section>
        );
      })}
    </div>
  );
}
