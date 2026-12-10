import { useEffect, useState, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { Globe } from "lucide-react";

type RowElement = ReactElement<{ onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void }>;
import type { SidebarRow, TreeProject } from "../model/session-tree.js";
import { VirtualList } from "../primitives/VirtualList.js";
import { ComputerRow, GroupRow, ProjectRow, SessionRow, SpaceRow } from "./SidebarRows.js";
import { SectionHeader } from "./SectionHeader.js";
import type { MenuSection } from "./Menu.js";

/** Row pitch: Figma sidebar rows are 28 px tall with a 1 px gap (`3088:43881`: rows at y 29, 58, 87…). */
export const SIDEBAR_ROW_HEIGHT = 29;

/** Trees listening for the row menu's Rename (a module emitter, not a window event). */
const renameListeners = new Set<(sessionId: string) => void>();

/**
 * The row menu's Rename: the sidebar row of terminal `sessionId` turns into its inline name field. Deferred a frame
 * so the menu has closed and returned focus to the row before the field takes it (ui-review P2).
 */
/** A few sidebars (Web, Electron, the docked Chats tree) subscribe; the cap only stops a leak from growing. */
const MAX_RENAME_LISTENERS = 16;

export function subscribeSidebarRename(listener: (sessionId: string) => void): () => void {
  if (renameListeners.size >= MAX_RENAME_LISTENERS) renameListeners.delete(renameListeners.values().next().value!);
  renameListeners.add(listener);
  return () => { renameListeners.delete(listener); };
}

export function requestSidebarRename(sessionId: string): void {
  requestAnimationFrame(() => { for (const listener of [...renameListeners]) listener(sessionId); });
}

/** The row menu's Copy ID: the terminal's tab ID (`tt_…`, what `matrix shell connect --tab` takes), as the row tooltip shows. */
/** After an inline rename, keyboard focus returns to the row. */
function focusRow(key: string): void {
  requestAnimationFrame(() => document.getElementById(`st-row-${key}`)?.focus());
}

export async function copyTerminalId(sessionId: string): Promise<boolean> {
  const id = sessionId.split(":").pop() ?? sessionId;
  if (!navigator.clipboard) return false;
  try {
    await navigator.clipboard.writeText(id);
    return true;
  } catch (error: unknown) {
    console.warn("[studio] copy ID failed:", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}



export interface SidebarTreeProps {
  rows: readonly SidebarRow[];
  selectedKey?: string | null;
  label?: string;
  onOpen: (row: SidebarRow) => void;
  onToggle: (key: string) => void;
  /** Hover intent (prefetch after 120 ms is the host's job). */
  onHover?: (row: SidebarRow | null) => void;
  onNewInComputer?: (computerId: string) => void;
  /**
   * A computer's or project's "+" opens this New… menu (Figma L7.1) scoped to that place; wins over `onNewInComputer`.
   * `project` is set for a project row (not the loose Terminals group).
   */
  newMenuFor?: (computerId: string, project?: TreeProject) => readonly MenuSection[];
  /** Inline rename of a terminal row (double-click, F2 or the row menu's Rename); the host saves it. */
  onRenameSession?: (row: Extract<SidebarRow, { type: "session" }>, name: string) => void;
  /** Wraps a row with its context menu (right-click, ⇧F10). */
  wrapRow?: (row: SidebarRow, element: RowElement) => ReactNode;
  sectionActions?: (section: "pinned" | "chats") => ReactNode;
  initialHeight?: number;
}

function isExpandable(row: SidebarRow): row is Extract<SidebarRow, { expanded: boolean }> {
  return row.type === "computer" || row.type === "project" || row.type === "workspace" || (row.type === "group" && row.collapsible)
    || (row.type === "session" && row.expanded !== undefined);
}

/**
 * Computer headers and group heads collapse on click (sidebar option A: a computer click never filters). An agent or
 * split row opens its terminal (its chevron toggles); one with nothing to open (inert) toggles instead.
 */
function togglesOnClick(row: SidebarRow): boolean {
  return row.type === "computer" || row.type === "workspace" || (row.type === "group" && row.collapsible)
    || (row.type === "session" && row.inert === true && row.expanded !== undefined);
}

/** The row's grey text: an agent's project or "subagent", a split's pane count. */
function sessionSub(row: Extract<SidebarRow, { type: "session" }>): string | undefined {
  if (row.node) return row.node.role === "subagent" ? "subagent" : row.node.project ? `· ${row.node.project}` : undefined;
  if (row.split) return `· ${row.split.panes} panes`;
  return undefined;
}

function parentIndex(rows: readonly SidebarRow[], index: number): number {
  const depth = rows[index]?.depth ?? 0;
  for (let i = index - 1; i >= 0; i -= 1) if ((rows[i]?.depth ?? 0) < depth && rows[i]!.type !== "section") return i;
  return -1;
}

/**
 * The bottom sidebar pane: computers → projects → workspaces → sessions, then Pinned and Chats.
 * Virtualized (≤ 60 rows in the DOM for 10,000), roving tabindex, ↑↓ move, ← collapses or goes to the
 * parent, → expands, Enter opens.
 */
function isFocusable(row: SidebarRow | undefined): boolean {
  return row !== undefined && row.type !== "section" && row.type !== "cap" && !(row.type === "group" && !row.collapsible);
}

/** Nearest focusable row at or after `from` in `direction`; -1 when none. */
function nearestFocusable(rows: readonly SidebarRow[], from: number, direction: 1 | -1): number {
  for (let i = from; i >= 0 && i < rows.length; i += direction) if (isFocusable(rows[i])) return i;
  return -1;
}

export function SidebarTree({ rows, selectedKey, label = "Computers and chats", onOpen, onToggle, onHover, onNewInComputer, newMenuFor, onRenameSession, wrapRow, sectionActions, initialHeight }: SidebarTreeProps) {
  const [focusIndex, setFocusIndex] = useState(0);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  // The row menu's Rename asks by terminal id; only this tree's row for it starts editing.
  useEffect(() => {
    if (!onRenameSession) return;
    const onRequest = (sessionId: string) => {
      const target = rows.find((row) => row.type === "session" && !row.inert && row.session.id === sessionId);
      if (target) setEditingKey(target.key);
    };
    return subscribeSidebarRename(onRequest);
  }, [rows, onRenameSession]);
  const clampedIndex = Math.min(focusIndex, Math.max(0, rows.length - 1));
  // Headings and the cap message are never focus targets (they have no row id or action).
  const focus = isFocusable(rows[clampedIndex]) ? clampedIndex : Math.max(nearestFocusable(rows, clampedIndex, 1), nearestFocusable(rows, clampedIndex, -1));

  const move = (next: number, direction: 1 | -1) => {
    const clamped = Math.max(0, Math.min(rows.length - 1, next));
    let target = nearestFocusable(rows, clamped, direction);
    if (target < 0) target = nearestFocusable(rows, clamped, direction === 1 ? -1 : 1);
    if (target < 0) return;
    setFocusIndex(target);
    requestAnimationFrame(() => document.getElementById(`st-row-${rows[target]?.key}`)?.focus());
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = rows[focus];
    if (!row) return;
    switch (event.key) {
      case "ArrowDown": event.preventDefault(); move(focus + 1, 1); break;
      case "ArrowUp": event.preventDefault(); move(focus - 1, -1); break;
      case "Home": event.preventDefault(); move(0, 1); break;
      case "End": event.preventDefault(); move(rows.length - 1, -1); break;
      case "ArrowRight":
        event.preventDefault();
        if (isExpandable(row) && !row.expanded) onToggle(row.key);
        else move(focus + 1, 1);
        break;
      case "ArrowLeft":
        event.preventDefault();
        if (isExpandable(row) && row.expanded) onToggle(row.key);
        else { const parent = parentIndex(rows, focus); if (parent >= 0) move(parent, -1); }
        break;
      case "Enter":
        event.preventDefault();
        if (!isFocusable(row)) break;
        if (togglesOnClick(row) && row.type !== "workspace") onToggle(row.key);
        else if (!(row.type === "session" && row.inert)) onOpen(row);
        break;
      case "F2": {
        // The row that has the key (the focused row) is the one to rename.
        const targetId = (event.target as HTMLElement).closest?.('[id^="st-row-"]')?.id;
        const target = rows.find((candidate) => `st-row-${candidate.key}` === targetId) ?? row;
        if (target.type === "session" && !target.inert && onRenameSession) { event.preventDefault(); setEditingKey(target.key); }
        break;
      }
      default:
    }
  };

  const renderRow = (index: number, style: CSSProperties) => {
    const row = rows[index]!;
    const common = {
      id: `st-row-${row.key}`,
      focused: index === focus,
      selected: selectedKey != null && (row.key === selectedKey || (row.type === "session" && row.terminalKey === selectedKey)),
      onMouseEnter: () => onHover?.(row),
      onMouseLeave: () => onHover?.(null),
      onClick: () => {
        setFocusIndex(index);
        if (togglesOnClick(row)) onToggle(row.key);
        else if (!(row.type === "session" && row.inert)) onOpen(row);
      },
    };
    let element: RowElement;
    switch (row.type) {
      case "computer":
        element = <ComputerRow {...common} tree level={1} expanded={row.expanded} label={row.computer.label} kind={row.computer.kind} connection={row.computer.connection} meta={row.meta} stale={row.computer.stale} onNew={onNewInComputer ? () => onNewInComputer(row.computer.id) : undefined} newMenu={newMenuFor?.(row.computer.id)} />;
        break;
      case "project":
        element = <ProjectRow {...common} level={2} expanded={row.expanded} name={row.project.name} meta={row.project.meta} loose={row.project.loose} newMenu={row.project.loose ? undefined : newMenuFor?.(row.computerId, row.project)} />;
        break;
      case "workspace":
        element = <ProjectRow {...common} level={3} expanded={row.expanded} name={row.workspace.name} indent={14} />;
        break;
      case "session": {
        const sessionRow = row;
        const renamable = Boolean(onRenameSession) && !row.inert;
        const editing = editingKey === row.key && renamable;
        element = <SessionRow {...common} level={row.depth + 1} title={row.session.title} kind={row.session.kind} status={row.session.status} meta={row.session.meta} indent={(row.depth - 1) * 14} dim={row.session.status === "offline"}
          // The terminal's ID, quietly: hover shows it; the row menu copies it.
          tooltip={row.inert ? undefined : `ID ${row.session.id.split(":").pop() ?? row.session.id}`}
          expanded={row.expanded}
          onToggleChildren={row.expanded !== undefined ? () => onToggle(row.key) : undefined}
          agent={row.session.agent} process={row.session.process} sub={sessionSub(row)} lines={row.lines}
          variant={row.node ? "agent" : row.split ? "split" : row.pane ? "pane" : undefined}
          agentLink={row.pane?.agentLink ? { name: row.pane.agentLink.name, agent: row.pane.agentLink.agent } : undefined}
          editing={editing}
          onRenameCommit={(name) => { setEditingKey(null); onRenameSession?.(sessionRow, name); focusRow(sessionRow.key); }}
          onRenameCancel={(via) => { setEditingKey(null); if (via === "key") focusRow(sessionRow.key); }}
          onDoubleClick={renamable ? () => setEditingKey(row.key) : undefined}
        />;
        // Nothing to act on: no row menu for a discovered Herdr terminal or an agent with no terminal listed.
        if (row.inert) return <div key={row.key} style={style} role="none">{element}</div>;
        break;
      }
      case "chat":
        // Figma 3b.2: a chat row reads like a session row (status, chat glyph, title, meta in the status tint).
        element = <SessionRow {...common} level={row.depth + 1} title={row.chat.title} kind="chat" status={row.chat.status} meta={row.chat.meta} indent={(row.depth - 1) * 14} icon={row.pinned ? Globe : undefined} />;
        break;
      case "space":
        element = <SpaceRow {...common} level={2} name={row.space.name} color={row.space.color} meta={row.space.meta} indent={14} />;
        break;
      case "group":
        // "In <space>" heads the scoped list like a section header (Figma 95.1); the others are collapsible heads.
        if (!row.collapsible) return <div key={row.key} style={style} role="presentation"><SectionHeader label={row.label} count={row.count} section={row.group} /></div>;
        element = <GroupRow {...common} level={row.depth + 1} expanded={row.expanded} group={row.group} label={row.label} count={row.count} meta={row.meta} indent={row.depth * 14} />;
        break;
      case "section":
        return <div key={row.key} style={style} role="presentation"><SectionHeader label={row.label} count={row.count} section={row.section} actions={sectionActions?.(row.section)} /></div>;
      case "cap":
        return <div key={row.key} style={style} className="st-row-cap" role="status">{`Showing ${row.shown.toLocaleString("en-US")} · refine search`}</div>;
      default: {
        const never: never = row;
        return never;
      }
    }
    return <div key={row.key} style={style} role="none">{wrapRow ? wrapRow(row, element) : element}</div>;
  };

  return (
    <VirtualList
      count={rows.length}
      rowHeight={SIDEBAR_ROW_HEIGHT}
      renderRow={renderRow}
      label={label}
      onKeyDown={onKeyDown}
      scrollToIndex={focus}
      focusIndex={focus}
      initialHeight={initialHeight}
    />
  );
}
