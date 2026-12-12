import { useEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { Globe } from "lucide-react";

type RowElement = ReactElement<{ onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void }>;
import type { SidebarChatScope, SidebarRow, SidebarScope, TreeProject } from "../model/session-tree.js";
import { VirtualList } from "../primitives/VirtualList.js";
import { subscribeSidebarComputerRename } from "./sidebar-computer-rename.js";
import { ArchiveRow, ComputerRow, GroupRow, MoreRow, ProjectRow, ScopeRow, SessionRow, ShelfHeader, ShowAllRow, ZoneRow } from "./SidebarRows.js";
import { SectionHeader } from "./SectionHeader.js";
import type { MenuSection } from "./Menu.js";
import type { ComputerTerminalChooser } from "./SourcedTerminalChooser.js";
import { INLINE_CREATE_ROWS, SidebarInlineCreate } from "./SidebarInlineCreate.js";
import type { InlineCreateModeId, InlineCreateModes, InlineCreatePlace, InlineCreateResult } from "./inline-create.js";
import { sidebarFolderLabel } from "../model/sidebar-items.js";
import type { SidebarSpaceActions, SidebarSpaceDrag } from "./sidebar-space-actions.js";
import { sidebarSessionDetail } from "./sidebar-session-detail.js";

/** Row pitch: Figma sidebar rows are 28 px tall with a 1 px gap (`3088:43881`: rows at y 29, 58, 87…). */
export const SIDEBAR_ROW_HEIGHT = 29;
const COMPACT_ROW_HEIGHT = 24;
const AGENT_ROW_HEIGHT = 28;
const SPACE_DRAG_TYPE = "application/x-matrix-studio-space-item";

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
  compact?: boolean;
  statusDot?: boolean;
  agentsPane?: boolean;
  selectedKey?: string | null;
  label?: string;
  onOpen: (row: SidebarRow) => void;
  /** Explicit tab open from ↗ or a modified row activation. Ordinary activation calls onOpen. */
  onOpenTerminalInTab?: (row: Extract<SidebarRow, { type: "session" }>) => void;
  onToggle: (key: string) => void;
  /** Hover intent (prefetch after 120 ms is the host's job). */
  onHover?: (row: SidebarRow | null) => void;
  onNewInComputer?: (computerId: string) => void;
  /**
   * A computer's or project's "+" opens this New… menu (Figma L7.1) scoped to that place; wins over `onNewInComputer`.
   * `project` is set for a project row (not the loose Terminals group).
   */
  newMenuFor?: (computerId: string, project?: TreeProject) => readonly MenuSection[];
  /**
   * Item 7 (t1jb): a computer whose "+" opens 25.1's terminal chooser (the host launches on it), with the rest of its
   * New… menu under the chooser; null keeps the New… menu. Wins over `newMenuFor` for that computer's "+".
   */
  terminalChooserFor?: (computerId: string) => ComputerTerminalChooser | null;
  /** Inline rename of a terminal row (double-click, F2 or the row menu's Rename); the host saves it. */
  onRenameSession?: (row: Extract<SidebarRow, { type: "session" }>, name: string) => void;
  /** Inline rename of a computer row (Hamed 15:3x: double-click, F2 or the row menu's Rename…); the host saves it. */
  onRenameComputer?: (computerId: string, name: string) => void;
  /** Hamed 16:2x: the suggested names shown under a computer's rename field (`sidebarComputerNameChips`). */
  computerNameChips?: (computerId: string) => readonly string[];
  /** Wraps a row with its context menu (right-click, ⇧F10). */
  wrapRow?: (row: SidebarRow, element: RowElement) => ReactNode;
  spaceActions?: SidebarSpaceActions;
  sectionActions?: (section: "pinned" | "chats") => ReactNode;
  initialHeight?: number;
  /** A group header's ↗ or a pinned scope row: open the scope's page (slice 5). Without it, no ↗ is shown. */
  onOpenScope?: (scope: SidebarScope) => void;
  /** Which scopes the host has a page for; the others get no ↗ and a pinned row for them opens nothing. All by default. */
  canOpenScope?: (scope: SidebarScope) => boolean;
  /** "N chats · Show all": open the scope's Chats page. Without it, the row is plain text. */
  onShowAllChats?: (scope: SidebarChatScope) => void;
  /**
   * Slice 1d (Figma 99.2): the inline create row, rendered under the row whose "+" opened it, else under the header
   * matching its place (a folder group, then the computer row), else at the top of Live.
   */
  inlineCreate?: SidebarInlineCreateSpec | null;
  /** The inline row closed (Esc, empty blur, or a success with its result); focus returns to the "+" that opened it. */
  onInlineCreateClose?: (result?: Extract<InlineCreateResult, { ok: true }>) => void;
  /**
   * Figma 97.2: an "Archive N" row ends the list (Live) when the host knows N > 0 (herdr-parity's attention counts,
   * not wired yet). Clicking it calls `onOpenArchive`; without it the row is not shown.
   */
  archivedCount?: number;
  onOpenArchive?: () => void;
}

export interface SidebarInlineCreateSpec {
  place: InlineCreatePlace;
  modes: InlineCreateModes;
  initialMode: InlineCreateModeId;
  /** Focus target for an editor opened outside the tree. */
  restoreFocus?: () => void;
  /** The computer the hint names; defaults to the place's computer id. */
  computerLabel?: string;
}

/** The inline create row's slots in the list (it is INLINE_CREATE_ROWS rows tall; slot 0 renders it). */
interface InlineSlot { type: "inline-create"; key: string; depth: number; slot: number }
/** The second row a computer's rename takes for its suggestion chips; the computer row renders over it. */
interface RenameChipsSlot { type: "rename-chips"; key: string; depth: number }
/** The "Archive N" footer row (Figma 97.2), after every model row. */
interface ArchiveSlot { type: "archive"; key: "archive"; depth: 0; count: number }
type TreeRow = SidebarRow | InlineSlot | RenameChipsSlot | ArchiveSlot;
type FillerSlot = InlineSlot | RenameChipsSlot;

const isFiller = (row: TreeRow | undefined): row is FillerSlot => row?.type === "inline-create" || row?.type === "rename-chips";
/** Slice 3: a Then-by-Status shelf is a quiet label (role="presentation"), not a tree item. */
const isShelfLabel = (row: TreeRow | undefined): boolean => row?.type === "group" && !row.collapsible;

/**
 * aria-level per row: `depth + 1`, less one per presentational shelf label above it, so items under a shelf sit at their
 * group's child level (the label adds visual indent only).
 */
function treeLevels(rows: readonly TreeRow[]): number[] {
  const shelves: number[] = [];
  return rows.map((row) => {
    while (shelves.length > 0 && shelves[shelves.length - 1]! >= row.depth) shelves.pop();
    const level = row.depth + 1 - shelves.length;
    if (isShelfLabel(row)) shelves.push(row.depth);
    return level;
  });
}

/** Rows a computer rename with chips takes: its own and the chip row under it. */
const RENAME_CHIPS_ROWS = 2;

function withRenameChipsRow(rows: readonly TreeRow[], editingKey: string): readonly TreeRow[] {
  const index = rows.findIndex((row) => row.key === editingKey);
  if (index < 0) return rows;
  const slot: RenameChipsSlot = { type: "rename-chips", key: "rename-chips", depth: rows[index]!.depth + 1 };
  return [...rows.slice(0, index + 1), slot, ...rows.slice(index + 1)];
}

/** The computer a header row belongs to (for matching a "+" to the inline row's place). */
function rowComputer(row: SidebarRow): string | undefined {
  if (row.type === "computer") return row.computer.id;
  if (row.type === "group" || row.type === "project") return row.computerId;
  return undefined;
}

/** Where the inline row goes: after the row whose "+" opened it, a matching folder or computer header, or Live's head. */
function inlineAnchor(rows: readonly SidebarRow[], spec: SidebarInlineCreateSpec, plusKey: string | null): number {
  const { computerId, parentFolder } = spec.place;
  if (plusKey) {
    const index = rows.findIndex((row) => row.key === plusKey && rowComputer(row) === computerId);
    if (index >= 0) return index;
  }
  if (parentFolder) {
    const label = sidebarFolderLabel(parentFolder);
    const index = rows.findIndex((row) => row.type === "group" && ((row.scope?.kind === "folder" && row.scope.id === label) || (row.group === "folder" && row.label === label)));
    if (index >= 0) return index;
  }
  const computer = rows.findIndex((row) => row.type === "computer" && row.computer.id === computerId);
  if (computer >= 0) return computer;
  return rows.findIndex((row) => row.type === "zone" && row.zone === "live");
}

function withInlineRow(rows: readonly SidebarRow[], anchor: number): TreeRow[] {
  const depth = anchor >= 0 ? (rows[anchor]?.depth ?? 0) + 1 : 1;
  const slots: InlineSlot[] = Array.from({ length: INLINE_CREATE_ROWS }, (_, slot) => ({ type: "inline-create", key: `inline-create:${slot}`, depth, slot }));
  return [...rows.slice(0, anchor + 1), ...slots, ...rows.slice(anchor + 1)];
}

function isExpandable(row: TreeRow): row is Extract<SidebarRow, { expanded: boolean }> {
  return row.type === "computer" || row.type === "project" || row.type === "workspace" || (row.type === "group" && row.collapsible)
    || row.type === "zone" || (row.type === "session" && row.expanded !== undefined);
}

/**
 * Computer headers, zones, group heads and "Show more" toggle on click (a computer click never filters; ↗ is the page).
 * An agent or split row opens its terminal (its chevron toggles); one with nothing to open (inert) toggles instead.
 */
function togglesOnClick(row: TreeRow): boolean {
  return row.type === "computer" || row.type === "workspace" || (row.type === "group" && row.collapsible) || row.type === "zone" || row.type === "more"
    || (row.type === "session" && row.inert === true && row.expanded !== undefined);
}

/** The row's grey text: an agent's project or "subagent", a split's pane count. */
function sessionSub(row: Extract<SidebarRow, { type: "session" }>): string | undefined {
  if (row.node) return row.node.role === "subagent" ? "subagent" : row.node.project ? `· ${row.node.project}` : undefined;
  if (row.split) return `· ${row.split.panes} panes`;
  return undefined;
}

function parentIndex(rows: readonly TreeRow[], index: number): number {
  const depth = rows[index]?.depth ?? 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    if ((rows[i]?.depth ?? 0) < depth && rows[i]!.type !== "section" && !isFiller(rows[i]) && !isShelfLabel(rows[i])) return i;
  }
  return -1;
}

function agentRowHeight(row: TreeRow): number {
  const session = row.type === "session" ? row.session : row.type === "chat" ? row.chat : undefined;
  return session && sidebarSessionDetail(session).detail ? 40 : AGENT_ROW_HEIGHT;
}

/**
 * The bottom sidebar pane: computers → projects → workspaces → sessions, then Pinned and Chats.
 * Virtualized (≤ 60 rows in the DOM for 10,000), roving tabindex, ↑↓ move, ← collapses or goes to the
 * parent, → expands, Enter opens.
 */
function isFocusable(row: TreeRow | undefined): boolean {
  return row !== undefined && row.type !== "section" && row.type !== "cap" && !isFiller(row) && !(row.type === "group" && !row.collapsible);
}

/** Nearest focusable row at or after `from` in `direction`; -1 when none. */
function nearestFocusable(rows: readonly TreeRow[], from: number, direction: 1 | -1): number {
  for (let i = from; i >= 0 && i < rows.length; i += direction) if (isFocusable(rows[i])) return i;
  return -1;
}

export function SidebarTree({ rows: sourceRows, compact, statusDot, agentsPane, selectedKey, label = "Computers and chats", onOpen, onOpenTerminalInTab, onToggle, onHover, onNewInComputer, newMenuFor, terminalChooserFor, onRenameSession, onRenameComputer, computerNameChips, wrapRow, spaceActions, sectionActions, initialHeight, onOpenScope, canOpenScope, onShowAllChats, inlineCreate, onInlineCreateClose, archivedCount, onOpenArchive }: SidebarTreeProps) {
  const spaceDrag = useRef<SidebarSpaceDrag | null>(null);
  const rowHeight = agentsPane ? AGENT_ROW_HEIGHT : compact ? COMPACT_ROW_HEIGHT : SIDEBAR_ROW_HEIGHT;
  // The row whose "+" was pressed last: the inline create row opens under it and focus returns to its "+".
  const plusKey = useRef<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const anchor = inlineCreate ? inlineAnchor(sourceRows, inlineCreate, plusKey.current) : -1;
  const anchorKey = anchor >= 0 ? sourceRows[anchor]!.key : null;
  // A computer being renamed shows its suggested names on a second row under it (Hamed 16:2x).
  const editingComputer = editingKey && onRenameComputer ? sourceRows.find((row) => row.key === editingKey && row.type === "computer") : undefined;
  const renameChips = editingComputer?.type === "computer" ? computerNameChips?.(editingComputer.computer.id) ?? [] : [];
  const withInline: readonly TreeRow[] = inlineCreate ? withInlineRow(sourceRows, anchor) : sourceRows;
  const withChips = renameChips.length > 0 && editingKey ? withRenameChipsRow(withInline, editingKey) : withInline;
  // Only when the host can open the archive: a row with nothing behind it would be a dead tree item (ui-review).
  const rows: readonly TreeRow[] = archivedCount && archivedCount > 0 && onOpenArchive ? [...withChips, { type: "archive", key: "archive", depth: 0, count: archivedCount }] : withChips;
  const rowHeights = useMemo(() => agentsPane ? rows.map(agentRowHeight) : undefined, [agentsPane, rows]);
  const levels = treeLevels(rows);
  const closeInline = (result?: Extract<InlineCreateResult, { ok: true }>, lightDismiss = false) => {
    const fromPlus = anchorKey !== null && plusKey.current === anchorKey;
    plusKey.current = null;
    onInlineCreateClose?.(result);
    if (lightDismiss) return;
    if (inlineCreate?.restoreFocus) {
      if (!result) requestAnimationFrame(inlineCreate.restoreFocus);
      return;
    }
    if (!anchorKey) return;
    requestAnimationFrame(() => {
      const row = document.getElementById(`st-row-${anchorKey}`);
      if (!row) return;
      // Focus within the row reveals its hover "+", which then takes focus.
      row.focus();
      if (fromPlus) row.querySelector<HTMLElement>(".st-row-menu-boundary button")?.focus();
    });
  };
  /** What a non-toggle row does on click or Enter: a pinned scope opens its page, Show all its Chats page. */
  const activate = (row: SidebarRow, explicitTab = false) => {
    if (row.type === "scope") { if (canOpenScope?.(row.scope) ?? true) onOpenScope?.(row.scope); }
    else if (row.type === "show-all") onShowAllChats?.(row.scope);
    else if (explicitTab && row.type === "session" && !row.inert && onOpenTerminalInTab) onOpenTerminalInTab(row);
    else if (!(row.type === "session" && row.inert)) onOpen(row);
  };
  const [focusPosition, setFocusPosition] = useState<{ index: number; key: string } | null>(null);
  const [scrollRequest, setScrollRequest] = useState(0);
  const setFocusIndex = (index: number) => {
    const key = rows[index]?.key;
    if (key) setFocusPosition((previous) => previous?.key === key && previous.index === index ? previous : { index, key });
  };
  // The row menu's Rename asks by terminal id; only this tree's row for it starts editing.
  useEffect(() => {
    if (!onRenameSession) return;
    const onRequest = (sessionId: string) => {
      const target = rows.find((row) => row.type === "session" && !row.inert && row.session.id === sessionId);
      if (target) setEditingKey(target.key);
    };
    return subscribeSidebarRename(onRequest);
  }, [rows, onRenameSession]);
  // The row menu's Rename… on a computer row asks by computer id (subscribed only when the host can save a name).
  useEffect(() => {
    if (!onRenameComputer) return;
    return subscribeSidebarComputerRename((computerId) => {
      const target = rows.find((row) => row.type === "computer" && row.computer.id === computerId);
      if (target) setEditingKey(target.key);
    });
  }, [rows, onRenameComputer]);
  const keyedIndex = focusPosition ? rows.findIndex(({ key }) => key === focusPosition.key) : -1;
  const clampedIndex = keyedIndex >= 0 ? keyedIndex : Math.min(focusPosition?.index ?? 0, Math.max(0, rows.length - 1));
  // Headings and the cap message are never focus targets (they have no row id or action).
  const focus = isFocusable(rows[clampedIndex]) ? clampedIndex : Math.max(nearestFocusable(rows, clampedIndex, 1), nearestFocusable(rows, clampedIndex, -1));

  const move = (next: number, direction: 1 | -1) => {
    const clamped = Math.max(0, Math.min(rows.length - 1, next));
    let target = nearestFocusable(rows, clamped, direction);
    if (target < 0) target = nearestFocusable(rows, clamped, direction === 1 ? -1 : 1);
    if (target < 0) return;
    setFocusIndex(target);
    if (agentsPane) setScrollRequest((request) => request + 1);
    requestAnimationFrame(() => document.getElementById(`st-row-${rows[target]?.key}`)?.focus({ preventScroll: agentsPane }));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // A row menu renders in a portal, so its keys bubble here through React: → opening "Move to project ›" must
    // not also move the tree's focus (which closes the menu). Only keys from the tree's own DOM drive it.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    const row = rows[focus];
    if (!row || isFiller(row)) return;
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
        if (row.type === "archive") onOpenArchive?.();
        else if (togglesOnClick(row) && row.type !== "workspace") onToggle(row.key);
        else activate(row, event.metaKey || event.ctrlKey);
        break;
      case "F2": {
        // The row that has the key (the focused row) is the one to rename.
        const targetId = (event.target as HTMLElement).closest?.('[id^="st-row-"]')?.id;
        const target: TreeRow = rows.find((candidate) => `st-row-${candidate.key}` === targetId) ?? row;
        if (target.type === "session" && !target.inert && onRenameSession) { event.preventDefault(); setEditingKey(target.key); }
        else if (target.type === "computer" && onRenameComputer) { event.preventDefault(); setEditingKey(target.key); }
        break;
      }
      default:
    }
  };

  const onFocusCapture = (event: FocusEvent<HTMLDivElement>) => {
    const target = event.target.closest<HTMLElement>('[role="treeitem"]');
    if (target && event.currentTarget.contains(target)) setFocusIndex(rows.findIndex(({ key }) => target.id === `st-row-${key}`));
  };

  const renderRow = (index: number, style: CSSProperties) => {
    const row = rows[index]!;
    // The computer row above renders its chip row over this slot.
    if (row.type === "rename-chips") return <div key={row.key} style={style} role="none" />;
    if (row.type === "inline-create") {
      if (row.slot > 0 || !inlineCreate) return <div key={row.key} style={style} role="none" />;
      return (
        <div key={row.key} style={{ ...style, height: INLINE_CREATE_ROWS * rowHeight, zIndex: 1 }} role="none">
          <SidebarInlineCreate place={inlineCreate.place} modes={inlineCreate.modes} initialMode={inlineCreate.initialMode}
            computerLabel={inlineCreate.computerLabel ?? inlineCreate.place.computerId} indent={(row.depth - 1) * 14} onClose={closeInline} onLightDismiss={() => closeInline(undefined, true)} />
        </div>
      );
    }
    const level = levels[index] ?? row.depth + 1;
    if (row.type === "archive") {
      return (
        <div key={row.key} style={style} role="none">
          <ArchiveRow id={`st-row-${row.key}`} level={level} focused={index === focus} count={row.count} interactive={Boolean(onOpenArchive)}
            onClick={() => { setFocusIndex(index); onOpenArchive?.(); }} />
        </div>
      );
    }
    // A press on the row's "+" (pointer or keyboard) marks it as the place an inline create row opens under.
    const markPlus = (event: { target: EventTarget }) => {
      if ((event.target as Element).closest?.(".st-row-menu-boundary")) plusKey.current = row.key;
    };
    const common = {
      id: `st-row-${row.key}`,
      focused: index === focus,
      selected: selectedKey != null && (row.key === selectedKey || (row.type === "session" && row.terminalKey === selectedKey)),
      onMouseEnter: () => onHover?.(row),
      onMouseLeave: () => onHover?.(null),
      onClick: (event: MouseEvent<HTMLDivElement>) => {
        setFocusIndex(index);
        if (togglesOnClick(row)) onToggle(row.key);
        else activate(row, event.metaKey || event.ctrlKey);
      },
    };
    const openScope = (scope: SidebarScope | undefined) => (scope && onOpenScope && (canOpenScope?.(scope) ?? true) ? () => onOpenScope(scope) : undefined);
    let element: RowElement;
    let rowStyle = style;
    switch (row.type) {
      case "computer": {
        const computerRow = row;
        const editing = editingKey === row.key && Boolean(onRenameComputer);
        const chips = editing && renameChips.length > 0 ? renameChips : undefined;
        if (chips) rowStyle = { ...style, height: RENAME_CHIPS_ROWS * rowHeight, zIndex: 1 };
        element = <ComputerRow {...common} tree level={1} expanded={row.expanded} label={row.computer.label} kind={row.computer.kind} connection={row.computer.connection} meta={row.meta} stale={row.computer.stale} onNew={onNewInComputer ? () => onNewInComputer(row.computer.id) : undefined} newMenu={newMenuFor?.(row.computer.id)} onOpenScope={openScope(row.scope)}
          chooser={terminalChooserFor?.(row.computer.id) ?? undefined}
          editing={editing} renameChips={chips} rollup={row.rollup}
          onRenameCommit={(name) => { setEditingKey(null); onRenameComputer?.(computerRow.computer.id, name); focusRow(computerRow.key); }}
          onRenameCancel={(via) => { setEditingKey(null); if (via === "key") focusRow(computerRow.key); }}
          onDoubleClick={onRenameComputer ? () => setEditingKey(computerRow.key) : undefined} />;
        break;
      }
      case "zone":
        element = <ZoneRow {...common} level={1} expanded={row.expanded} label={row.label} count={row.count} showCount={row.zone !== "live"} />;
        break;
      case "scope":
        element = <ScopeRow {...common} level={level} label={row.label} kindLabel={row.kindLabel} indent={(row.depth - 1) * 14} />;
        break;
      case "more":
        element = <MoreRow {...common} level={level} expanded={row.expanded} hidden={row.hidden} indent={(row.depth - 1) * 14} />;
        break;
      case "show-all":
        element = <ShowAllRow {...common} level={level} total={row.total} interactive={Boolean(onShowAllChats)} indent={(row.depth - 1) * 14} />;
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
        element = <SessionRow {...common} level={level} title={row.session.title} kind={row.session.kind} status={row.session.status} meta={row.session.meta} compact={compact} statusDot={statusDot} agentsPane={agentsPane} indent={(agentsPane ? row.depth : row.depth - 1) * 14} dim={row.session.status === "offline" || row.offline === true}
          computerChip={row.computerChip} extraSpaces={row.extraSpaces} linkTo={row.linkTo?.label} failed={row.failed === true} settled={row.settled} review={row.review === true} rollup={row.rollup}
          // The terminal's ID, quietly: hover shows it; the row menu copies it.
          tooltip={row.inert ? undefined : `ID ${row.session.id.split(":").pop() ?? row.session.id}`}
          expanded={row.expanded}
          onOpenTab={!row.inert && onOpenTerminalInTab ? () => onOpenTerminalInTab(row) : undefined}
          onToggleChildren={row.expanded !== undefined ? () => onToggle(row.key) : undefined}
          agent={row.session.agent} process={row.session.process} sub={sessionSub(row)} lines={row.lines}
          agentSessionTitle={row.session.agentSessionTitle} currentAction={row.session.currentAction} git={row.session.git}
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
        element = <SessionRow {...common} level={level} title={row.chat.title} kind="chat" status={row.chat.status} meta={row.chat.meta} currentAction={row.chat.currentAction} git={row.chat.git} compact={compact} statusDot={statusDot} agentsPane={agentsPane} indent={(agentsPane ? row.depth : row.depth - 1) * 14} icon={row.pinned ? Globe : undefined} computerChip={row.computerChip} failed={row.failed === true} settled={row.settled} review={row.review === true} />;
        break;
      case "group": {
        // Slice 3 (Figma 97.2): a shelf is a quiet label one level under its group, never a tree item.
        if (!row.collapsible && row.shelf) {
          return <div key={row.key} style={style} role="presentation"><ShelfHeader shelf={row.shelf} label={row.label} count={row.count} indent={row.depth * 14} /></div>;
        }
        if (!row.collapsible) return <div key={row.key} style={style} role="presentation"><SectionHeader label={row.label} count={row.count} section={row.group} /></div>;
        // A lens group on one computer gets that place's New… "+" (the Computer lens has it on the computer row).
        const newMenu = row.depth === 0 && row.computerId && !row.group.startsWith("herdr")
          ? newMenuFor?.(row.computerId, row.projectId ? { id: row.projectId, name: row.label, sessions: [] } : undefined)
          : undefined;
        element = <GroupRow {...common} level={level} expanded={row.expanded} group={row.group} label={row.label} count={row.count} meta={row.meta} indent={row.depth * 14}
          color={row.color} shelf={row.shelf} dimmed={row.dimmed} onOpenScope={openScope(row.scope)} newMenu={newMenu} rollup={row.rollup} />;
        break;
      }
      case "section":
        return <div key={row.key} style={style} role="presentation"><SectionHeader label={row.label} count={row.count} section={row.section} actions={sectionActions?.(row.section)} /></div>;
      case "cap":
        return <div key={row.key} style={style} className="st-row-cap" role="status">{`Showing ${row.shown.toLocaleString("en-US")} · refine search`}</div>;
      default: {
        const never: never = row;
        return never;
      }
    }
    const drag = spaceActions?.dragItem(row);
    const dropScope = row.type === "group" && row.scope && (row.scope.kind === "space" || row.scope.kind === "unsorted") ? row.scope : undefined;
    return <div key={row.key} style={rowStyle} role="none" onPointerDownCapture={markPlus} onKeyDownCapture={markPlus}
      draggable={drag ? true : undefined}
      onDragStart={drag ? (event) => {
        event.dataTransfer.setData(SPACE_DRAG_TYPE, "1");
        event.dataTransfer.effectAllowed = "move";
        spaceDrag.current = drag;
      } : undefined}
      onDragEnd={drag ? () => { spaceDrag.current = null; } : undefined}
      onDragOver={spaceActions && dropScope ? (event) => {
        if (!spaceDrag.current || !event.dataTransfer.types.includes(SPACE_DRAG_TYPE) || !spaceActions.canDrop(spaceDrag.current, dropScope)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      } : undefined}
      onDrop={spaceActions && dropScope ? (event) => {
        const source = spaceDrag.current;
        spaceDrag.current = null;
        if (!source || !event.dataTransfer.types.includes(SPACE_DRAG_TYPE) || !spaceActions.canDrop(source, dropScope)) return;
        event.preventDefault();
        spaceActions.drop(source, dropScope);
      } : undefined}
    >{wrapRow ? wrapRow(row, element) : element}</div>;
  };

  return (
    <VirtualList
      count={rows.length}
      rowHeight={rowHeight}
      rowHeights={rowHeights}
      renderRow={renderRow}
      label={label}
      onKeyDown={onKeyDown}
      onFocusCapture={agentsPane ? onFocusCapture : undefined}
      scrollToIndex={focus}
      scrollRequest={agentsPane ? scrollRequest : undefined}
      focusIndex={focus}
      retainFocusedRow={agentsPane}
      className={agentsPane ? "st-agents-list" : undefined}
      initialHeight={initialHeight}
    />
  );
}
