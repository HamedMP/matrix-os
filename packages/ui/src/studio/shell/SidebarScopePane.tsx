import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUpRight, Bookmark, ChevronDown, Folder, Plus } from "lucide-react";
import { Button } from "../../Button.js";
import { STUDIO_COMPUTER_ICONS } from "../icon-map.js";
import {
  studioSidebarV1ScopeKey, type StudioSidebarV1Model, type StudioSidebarV1Scope, type StudioSidebarV1ScopeRow,
} from "../model/sidebar-v1.js";
import { IconButton } from "../primitives/IconButton.js";
import { EmptyState } from "./EmptyState.js";
import type { SidebarTreeProps } from "./SidebarTree.js";

export interface StudioSidebarV1Props {
  model: StudioSidebarV1Model;
  selection: StudioSidebarV1Scope;
  onSelect: (scope: StudioSidebarV1Scope) => void;
  onPinScope?: (scope: StudioSidebarV1Scope, pinned: boolean) => void;
}

type ScopePaneProps = StudioSidebarV1Props & Pick<SidebarTreeProps, "onOpenScope" | "canOpenScope"> & {
  onAddComputer?: () => void;
  onAddProject?: () => void;
  rowActions?: (row: StudioSidebarV1ScopeRow) => ReactNode;
};

const SECTION_LABEL = { pinned: "Pinned", computers: "Computers", projects: "Projects" } as const;

export function SidebarScopePane({ model, selection, onSelect, onPinScope, onOpenScope, canOpenScope, onAddComputer, onAddProject, rowActions }: ScopePaneProps) {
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

  const visible = (rows: readonly StudioSidebarV1ScopeRow[]): StudioSidebarV1ScopeRow[] =>
    rows.flatMap((row) => [row, ...(expansion[row.key] !== false ? visible(row.children ?? []) : [])]);
  const activeSections = model.sections.filter((section) => section.id !== "pinned" || section.rows.length > 0);
  const available = activeSections.flatMap((section) => (expansion[section.id] ?? !section.collapsed) ? visible(section.rows) : []);
  const tabKey = available.some((row) => row.key === focusKey) ? focusKey : available[0]?.key;

  const keyDown = (event: KeyboardEvent<HTMLButtonElement>, row: StudioSidebarV1ScopeRow, expanded: boolean, parent: string | null) => {
    const entries = buttons();
    const i = entries.indexOf(event.currentTarget);
    let next: HTMLButtonElement | undefined;
    switch (event.key) {
      case "ArrowUp": next = entries[Math.max(0, i - 1)]; break;
      case "ArrowDown": next = entries[Math.min(i + 1, entries.length - 1)]; break;
      case "Home": next = entries[0]; break;
      case "End": next = entries.at(-1); break;
      case "ArrowLeft":
        if (expanded) toggle(row.key, false);
        else next = entries.find((button) => button.dataset.scopeRow === parent);
        break;
      case "ArrowRight":
        if (expanded && row.children?.length) next = entries[i + 1];
        else if (row.children?.length) toggle(row.key, true);
        break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    next?.focus();
  };

  const renderRow = (row: StudioSidebarV1ScopeRow, parent: string | null): ReactNode => {
    const scope = row.scope;
    const identity = studioSidebarV1ScopeKey(scope);
    const selected = identity === selectedKey;
    const expandable = Boolean(row.children?.length);
    const expanded = expandable && expansion[row.key] !== false;
    const Computer = row.computer && STUDIO_COMPUTER_ICONS[row.computer.kind];
    return (
      <li key={row.key}>
        <div className="st-v1-scope-wrap" data-selected={selected}>
          {expandable ? <button type="button" className="st-v1-disclosure" tabIndex={-1}
            aria-label={`${expanded ? "Collapse" : "Expand"} ${row.label}`} aria-expanded={expanded}
            onClick={() => toggle(row.key, !expanded)}>
            <ChevronDown className="st-v1-chevron" data-expanded={expanded} aria-hidden />
          </button> : <span className="st-v1-disclosure" />}
          <button type="button" className="st-row st-v1-scope" data-studio-nav="" data-scope-row={row.key} data-scope-identity={identity}
            aria-label={row.unavailable ? `${row.label}, computer unavailable` : row.label} title={row.path || row.label}
            data-dim={row.unavailable ? "true" : undefined} aria-pressed={selected} aria-expanded={expandable ? expanded : undefined}
            tabIndex={row.key === tabKey ? 0 : -1} onFocus={() => setFocusKey(row.key)} onKeyDown={(event) => keyDown(event, row, expanded, parent)}
            onClick={() => onSelect(scope)}>
            {Computer && row.computer ? <span className="st-v1-computer-mark" data-kind={row.computer.kind}><Computer aria-hidden /></span>
              : scope.kind === "project" ? <Folder aria-hidden /> : scope.kind === "space" ? <span className="st-v1-space-dot" data-color={row.color} /> : null}
            <span className="st-v1-scope-name">{row.label}</span>
            {row.computer ? <span role="img" aria-label={row.computer.connection} className="st-v1-online" data-connection={row.computer.connection} /> : null}
            {row.unavailable || row.path || row.computer?.meta ? <span className="st-v1-meta">{row.unavailable ? "Computer unavailable" : row.path || row.computer?.meta}</span> : null}
            <span className="st-v1-scope-spacer" />
            {row.count !== undefined ? <span className="st-row-meta">{row.count}</span> : null}
          </button>
          {scope.kind !== "all" ? (
            <div className="st-v1-scope-actions">
              {onOpenScope && (canOpenScope?.(scope) ?? true) ? <IconButton icon={ArrowUpRight} label={`Open ${row.label} in tab`} onClick={() => onOpenScope(scope)} /> : null}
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
        {expanded ? <ul>{row.children?.map((child) => renderRow(child, row.key))}</ul> : null}
      </li>
    );
  };

  return (
    <div className="st-v1-scopes" role="region" aria-label="Sidebar scopes" ref={region} tabIndex={-1}>
      {activeSections.map((section) => {
        const expanded = expansion[section.id] ?? !section.collapsed;
        const projects = section.id === "projects";
        const rows = expanded && section.rows.length > 0 ? <ul>{section.rows.map((row) => renderRow(row, null))}</ul> : null;
        return (
          <section key={section.id} className="st-v1-section" data-section={section.id} aria-label={SECTION_LABEL[section.id]}>
            <div className="st-v1-section-header">
              <button type="button" aria-expanded={expanded} onClick={() => toggle(section.id, !expanded)}>
                <ChevronDown className="st-v1-chevron" data-expanded={expanded} aria-hidden />{SECTION_LABEL[section.id]}
              </button>
              {projects ? (
                <IconButton className="st-v1-projects-open" icon={Plus} label="Open folder…" disabled={!onAddProject} onClick={onAddProject} />
              ) : (
                <>
                  <span className="st-v1-section-line" />
                  {section.id === "computers" && onAddComputer ? <IconButton icon={Plus} label="Add a computer" onClick={onAddComputer} /> : null}
                </>
              )}
            </div>
            {projects && expanded ? (
              <div className="st-v1-projects-list">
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
