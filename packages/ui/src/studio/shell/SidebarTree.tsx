import { useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { SidebarRow } from "../model/session-tree.js";
import { VirtualList } from "../primitives/VirtualList.js";
import { ComputerRow, ProjectRow, SessionRow, SidebarItem } from "./SidebarRows.js";
import { SectionHeader } from "./SectionHeader.js";
import { Status } from "../primitives/Status.js";
import { STUDIO_KIND_ICONS } from "../icon-map.js";

export const SIDEBAR_ROW_HEIGHT = 28;

type Session = Extract<SidebarRow, { type: "session" }>;

export interface SidebarTreeProps {
  rows: readonly SidebarRow[];
  selectedKey?: string | null;
  label?: string;
  onOpen: (row: SidebarRow) => void;
  onOpenInTab?: (row: Session) => void;
  canOpenInTab?: (row: Session) => boolean;
  onToggle: (key: string) => void;
  /** Hover intent (prefetch after 120 ms is the host's job). */
  onHover?: (row: SidebarRow | null) => void;
  onNewInComputer?: (computerId: string) => void;
  /** Wraps a row with its context menu (right-click, ⇧F10). */
  wrapRow?: (row: SidebarRow, element: ReactNode) => ReactNode;
  sectionActions?: (section: "pinned" | "chats") => ReactNode;
  initialHeight?: number;
}

function isExpandable(row: SidebarRow): row is Extract<SidebarRow, { expanded: boolean }> {
  return row.type === "computer" || row.type === "project" || row.type === "workspace";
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
  return row !== undefined && row.type !== "section" && row.type !== "cap";
}

/** Nearest focusable row at or after `from` in `direction`; -1 when none. */
function nearestFocusable(rows: readonly SidebarRow[], from: number, direction: 1 | -1): number {
  for (let i = from; i >= 0 && i < rows.length; i += direction) if (isFocusable(rows[i])) return i;
  return -1;
}

export function SidebarTree({ rows, selectedKey, label = "Computers and chats", onOpen, onOpenInTab, canOpenInTab, onToggle, onHover, onNewInComputer, wrapRow, sectionActions, initialHeight }: SidebarTreeProps) {
  const [focusIndex, setFocusIndex] = useState(0);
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
        if (event.target instanceof HTMLButtonElement) break;
        event.preventDefault();
        if (row.type === "section" || row.type === "cap") break;
        onOpen(row);
        break;
      default:
    }
  };

  const renderRow = (index: number, style: CSSProperties) => {
    const row = rows[index]!;
    const common = {
      id: `st-row-${row.key}`,
      focused: index === focus,
      selected: row.key === selectedKey,
      onMouseEnter: () => onHover?.(row),
      onMouseLeave: () => onHover?.(null),
      onClick: () => {
        setFocusIndex(index);
        if (isExpandable(row) && row.type !== "computer" && row.type !== "project") onToggle(row.key);
        else onOpen(row);
      },
    };
    let element: ReactNode;
    switch (row.type) {
      case "computer":
        element = <ComputerRow {...common} tree level={1} expanded={row.expanded} label={row.computer.label} kind={row.computer.kind} connection={row.computer.connection} meta={row.meta} stale={row.computer.stale} onNew={onNewInComputer ? () => onNewInComputer(row.computer.id) : undefined} />;
        break;
      case "project":
        element = <ProjectRow {...common} level={2} expanded={row.expanded} name={row.project.name} meta={row.project.meta} />;
        break;
      case "workspace":
        element = <ProjectRow {...common} level={3} expanded={row.expanded} name={row.workspace.name} indent={26} blockTitleReplay={row.workspace.blockTitleReplay} />;
        break;
      case "session":
        element = <SessionRow {...common} level={row.depth + 1} title={row.session.title} kind={row.session.kind}
          status={row.session.status} meta={row.session.meta} indent={row.depth === 3 ? 40 : 26}
          dim={row.session.status === "offline"} foregroundAgent={row.session.foregroundAgent}
          blockTitleReplay={row.session.blockTitleReplay}
          hoverAction={onOpenInTab && canOpenInTab?.(row) ? <button type="button" className="st-icon-btn st-row-hover-action"
            data-size="sm" aria-label={`Open ${row.session.title} in a tab`}
            onClick={(event) => { event.stopPropagation(); onOpenInTab(row); }}>
            <ArrowUpRight aria-hidden strokeWidth={1.75} />
          </button> : null} />;
        break;
      case "chat": {
        const Icon = STUDIO_KIND_ICONS.chat;
        element = <SidebarItem {...common} label={row.chat.title} meta={row.chat.meta} lead={<><Status status={row.chat.status} /><Icon aria-hidden strokeWidth={1.75} /></>} />;
        break;
      }
      case "section":
        return <div key={row.key} style={style} role="presentation"><SectionHeader label={row.label} count={row.count} actions={sectionActions?.(row.section)} /></div>;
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
