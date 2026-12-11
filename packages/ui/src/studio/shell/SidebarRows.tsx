import { useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { ArrowUpRight, ChevronDown, Columns2, Folder, GitBranch, GitPullRequest, Inbox, MessageSquare, Monitor, Plus, Square, type LucideIcon } from "lucide-react";
import { isAgentLogoKind } from "../../agent-logo-kind.js";
import { PaneAgentMark } from "./StudioPaneHeader.js";
import { HerdrAgentMark } from "../../terminal/HerdrAgentMark.js";
import { STUDIO_COMPUTER_ICONS, STUDIO_KIND_ICONS, type StudioComputerIconKind, type StudioStatusKind } from "../icon-map.js";
import { Status } from "../primitives/Status.js";
import { ComputerMark } from "../primitives/ComputerMark.js";
import type { ComputerColor, ComputerIdentity } from "../computers/computer-identity.js";
import type { SidebarCurrentAction, SidebarGroupKind, SidebarSpaceColor, TreeSession } from "../model/session-tree.js";
import type { SidebarStatusShelf } from "../model/sidebar-shelves.js";
import { statusLabel, type MachineConnection } from "../primitives/primitive-model.js";
import { Menu, type MenuSection } from "./Menu.js";
import { newMenuExtras } from "./NewMenu.js";
import { SourcedTerminalChooserMenu, type ComputerTerminalChooser } from "./SourcedTerminalChooser.js";
import { sidebarSessionDetail } from "./sidebar-session-detail.js";

interface RowBase {
  selected?: boolean;
  focused?: boolean;
  style?: CSSProperties;
  onClick?: (event: MouseEvent<HTMLDivElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onDoubleClick?: (event: MouseEvent<HTMLDivElement>) => void;
  /** Native hover tooltip (a terminal row shows its ID). */
  tooltip?: string;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  /** Hover action (⋯ menu, + new) shown on hover/focus. */
  hoverAction?: ReactNode;
  id?: string;
  role?: "treeitem" | "option";
  level?: number;
  expanded?: boolean;
}

function rowProps(base: RowBase, label: string) {
  return {
    id: base.id,
    "data-studio-nav": "",
    role: base.role ?? "treeitem",
    "aria-selected": base.selected ?? false,
    "aria-level": base.role === "option" ? undefined : base.level,
    "aria-expanded": base.expanded,
    "aria-label": label,
    tabIndex: base.focused ? 0 : -1,
    className: "st-row",
    style: base.style,
    onClick: base.onClick,
    onKeyDown: base.onKeyDown,
    onDoubleClick: base.onDoubleClick,
    title: base.tooltip,
    onMouseEnter: base.onMouseEnter,
    onMouseLeave: base.onMouseLeave,
  };
}


/** The local computer's default name (Hamed 15:2x); the owner can rename it (15:3x). */
const LOCAL_COMPUTER_DEFAULT_NAME = "This computer";

export interface ComputerRowProps extends RowBase {
  label: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
  meta: string;
  stale?: boolean;
  /** Tree variant shows the chevron and a + on hover; the top pane does not. */
  tree?: boolean;
  onNew?: () => void;
  /** The "+" opens this New… menu (Figma L7.1) for the computer instead of running `onNew`. */
  newMenu?: readonly MenuSection[];
  /** The "+" opens 25.1's terminal chooser (item 7, t1jb), with `newMenu`'s other entries under it; wins over `newMenu`. */
  chooser?: ComputerTerminalChooser;
  /** Inline rename (Hamed 15:3x): the name becomes a field while editing. */
  editing?: boolean;
  onRenameCommit?: (name: string) => void;
  onRenameCancel?: (via: "key" | "blur") => void;
  /**
   * Hamed 16:2x: suggested names, one compact chip row under the field while editing (the tree gives the row a second
   * slot). A chip fills the field; Enter in the field saves.
   */
  renameChips?: readonly string[];
  /** With several computers, the computer's mark (Figma section 89) replaces the kind icon. */
  identity?: ComputerIdentity;
  indent?: number;
  /** Computer lens: the header's ↗ opens the computer page. */
  onOpenScope?: () => void;
  /** A collapsed computer group's roll-up, read in its accessible name only (ui-review). */
  rollup?: string;
}

/**
 * A row's "+" that opens the New… menu (Figma L7.1). React bubbles the portaled items' clicks and keys through the row,
 * so they stop at this boundary and never open, select or toggle the row.
 */
export function RowNewMenu({ sections, label }: { sections: readonly MenuSection[]; label: string }) {
  return (
    <span className="st-row-menu-boundary" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <Menu sections={sections} label={label} trigger={
        <button type="button" className="st-icon-btn st-row-hover-action" data-size="sm" aria-label={label}>
          <Plus aria-hidden strokeWidth={1.75} />
        </button>
      } />
    </span>
  );
}

/** A computer row's "+" as 25.1's chooser (item 7): the source is taken at open; the row's other New… entries sit under it. */
export function RowTerminalChooser({ chooser, sections, label }: { chooser: ComputerTerminalChooser; sections?: readonly MenuSection[]; label: string }) {
  return (
    <span className="st-row-menu-boundary" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <SourcedTerminalChooserMenu source={chooser.source} onManage={chooser.onManage} onError={chooser.onError} shellShortcut={chooser.shellShortcut}
        footer={sections ? newMenuExtras(sections) : undefined} trigger={
          <button type="button" className="st-icon-btn st-row-hover-action" data-size="sm" aria-label={label}>
            <Plus aria-hidden strokeWidth={1.75} />
          </button>
        } />
    </span>
  );
}

/**
 * A group header's ↗ (Figma 97.2): opens the space, project, computer or queue page. It stops the click, so the header
 * itself still collapses.
 */
function OpenScopeButton({ label, onOpen }: { label: string; onOpen: () => void }) {
  return (
    <button type="button" className="st-icon-btn st-row-hover-action st-row-open" data-size="sm" aria-label={`Open ${label}`}
      onClick={(event) => { event.stopPropagation(); onOpen(); }} onKeyDown={(event) => event.stopPropagation()}>
      <ArrowUpRight aria-hidden strokeWidth={1.75} />
    </button>
  );
}

/** Left padding of a computer row, and how far its name sits from it (chevron 12 + icon 14 + two 8 px gaps). */
const computerRowPadding = (tree: boolean | undefined, indent: number) => (tree ? 6 : 8) + indent;
const computerNameOffset = (tree: boolean | undefined) => (tree ? 12 + 8 : 0) + 14 + 8;

/** A computer row: dot, name, one meta word ("7 running", "local", "ssh", "retry 3", "3d ago"). */
export function ComputerRow({ editing, onRenameCommit, onRenameCancel, renameChips, ...props }: ComputerRowProps) {
  if (editing && onRenameCommit && onRenameCancel) {
    return <EditingComputerRow {...props} onRenameCommit={onRenameCommit} onRenameCancel={onRenameCancel} renameChips={renameChips} />;
  }
  return <ComputerRowFrame {...props} name={<span className="st-row-label" data-weight={props.tree ? "medium" : undefined}>{props.label}</span>} />;
}

type ComputerRowFrameProps = Omit<ComputerRowProps, "editing" | "onRenameCommit" | "onRenameCancel" | "renameChips"> & { name: ReactNode; editing?: boolean };

function ComputerRowFrame({ label, kind, connection, meta, stale, tree, onNew, newMenu, chooser, identity, indent = 0, onOpenScope, name, editing, rollup, ...base }: ComputerRowFrameProps) {
  const Icon = STUDIO_COMPUTER_ICONS[kind];
  const dim = connection === "offline" || connection === "unavailable";
  // Hamed 16:2x: the device you are on always says so with a quiet badge after its name (only skipped while the name
  // itself still reads "This computer"), and a screen reader hears it with the name.
  const localBadge = kind === "local" && label.trim().toLowerCase() !== LOCAL_COMPUTER_DEFAULT_NAME.toLowerCase();
  const accessibleName = [label, localBadge ? LOCAL_COMPUTER_DEFAULT_NAME : "", meta, rollupName(base.expanded, rollup) ?? ""].filter(Boolean).join(", ");
  return (
    <div {...rowProps(base, accessibleName)} data-computer={tree ? "tree" : "option"} data-dim={dim ? "true" : undefined} style={{ ...base.style, paddingLeft: computerRowPadding(tree, indent) }}>
      {tree ? <ChevronDown className="st-row-chevron" data-expanded={base.expanded ? "true" : "false"} aria-hidden /> : null}
      {identity ? <ComputerMark identity={identity} /> : <Icon aria-hidden strokeWidth={1.75} />}
      {name}
      {localBadge && !editing ? <span className="st-row-badge" aria-hidden>{LOCAL_COMPUTER_DEFAULT_NAME}</span> : null}
      <span className="st-dot" data-state={connection} data-stale={stale ? "true" : undefined} aria-hidden />
      {tree ? null : <span className="st-row-spacer" aria-hidden />}
      {meta ? <span className="st-row-meta" data-tone={connection === "reconnecting" ? "working" : undefined}>{meta}</span> : null}
      {tree ? <span className="st-row-spacer" aria-hidden /> : null}
      {onOpenScope ? <OpenScopeButton label={label} onOpen={onOpenScope} /> : null}
      {chooser ? (
        <RowTerminalChooser chooser={chooser} sections={newMenu} label={`New in ${label}`} />
      ) : newMenu && newMenu.length > 0 ? (
        <RowNewMenu sections={newMenu} label={`New in ${label}`} />
      ) : onNew ? (
        <button type="button" className="st-icon-btn st-row-hover-action" data-size="sm" aria-label={`New in ${label}`} onClick={(event) => { event.stopPropagation(); onNew(); }}>
          <Plus aria-hidden strokeWidth={1.75} />
        </button>
      ) : null}
      {base.hoverAction}
    </div>
  );
}

type EditingComputerRowProps = Omit<ComputerRowProps, "editing" | "onRenameCommit" | "onRenameCancel"> & {
  onRenameCommit: (name: string) => void;
  onRenameCancel: (via: "key" | "blur") => void;
};

/**
 * A computer row while its name is a field. With suggestions, the field and the chip row under it are one rename area:
 * focus moving between them keeps editing; focus leaving the area cancels (the SidebarInlineCreate focus-within rule).
 */
function EditingComputerRow({ onRenameCommit, onRenameCancel, renameChips, ...props }: EditingComputerRowProps) {
  const [draft, setDraft] = useState(props.label);
  const field = useRef<HTMLInputElement | null>(null);
  const chips = useRef<HTMLDivElement | null>(null);
  const hasChips = (renameChips?.length ?? 0) > 0;
  const nameField = (
    <RenameField title={props.label} value={draft} onValueChange={setDraft} inputRef={field} onCommit={onRenameCommit} onCancel={onRenameCancel}
      cancelOnBlur={!hasChips} onTabForward={hasChips ? () => chips.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus() : undefined} />
  );
  const row = <ComputerRowFrame {...props} editing name={nameField} />;
  if (!hasChips) return row;
  return (
    <div className="st-row-rename-area"
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        onRenameCancel("blur");
      }}>
      {row}
      <RenameChips names={renameChips!} containerRef={chips} paddingLeft={computerRowPadding(props.tree, props.indent ?? 0) + computerNameOffset(props.tree)}
        onPick={(name) => { setDraft(name); field.current?.focus(); }}
        onBack={() => field.current?.focus()} />
    </div>
  );
}

/**
 * The rename's suggested names (Hamed 16:2x): one roving toolbar. ←/→ move between chips (wrapping), ⇧Tab returns to
 * the field, a click, Enter or Space fills the field. A pointer press keeps focus in the field. Keys never reach the tree.
 */
function RenameChips({ names, containerRef, paddingLeft, onPick, onBack }: {
  names: readonly string[];
  containerRef: RefObject<HTMLDivElement | null>;
  paddingLeft: number;
  onPick: (name: string) => void;
  onBack: () => void;
}) {
  const [active, setActive] = useState(0);
  const current = Math.min(active, names.length - 1);
  return (
    <div ref={containerRef} className="st-row-rename-chips" role="toolbar" aria-label="Suggested names" style={{ paddingLeft }}
      onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
      {names.map((name, index) => (
        <button key={name} type="button" className="st-row-rename-chip" tabIndex={index === current ? 0 : -1}
          onMouseDown={(event) => event.preventDefault()}
          onFocus={() => setActive(index)}
          onClick={() => onPick(name)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Tab" && event.shiftKey) { event.preventDefault(); onBack(); return; }
            const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            if (step === 0) return;
            event.preventDefault();
            const next = (index + step + names.length) % names.length;
            setActive(next);
            event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
          }}>
          {name}
        </button>
      ))}
    </div>
  );
}

export interface ProjectRowProps extends RowBase {
  name: string; meta?: string; indent?: number; loose?: boolean;
  /** The hover "+" opens this New… menu (Figma L7.1) for the project. */
  newMenu?: readonly MenuSection[];
}

/** Figma Project row `3031:122`: chevron, letter tile, name, branch meta. */
export function ProjectRow({ name, meta, indent = 0, loose, newMenu, ...base }: ProjectRowProps) {
  return (
    <div {...rowProps(base, meta ? `${name}, ${meta}` : name)} style={{ ...base.style, paddingLeft: 8 + indent }}>
      <ChevronDown className="st-row-chevron" data-expanded={base.expanded ? "true" : "false"} aria-hidden />
      <span className="st-row-tile" aria-hidden>{loose ? <STUDIO_KIND_ICONS.terminal strokeWidth={1.75} /> : name.slice(0, 1).toLowerCase()}</span>
      <span className="st-row-label">{name}</span>
      {meta ? <span className="st-row-meta">{meta}</span> : null}
      {newMenu && newMenu.length > 0 ? <RowNewMenu sections={newMenu} label={`New in ${name}`} /> : null}
      {base.hoverAction}
    </div>
  );
}

export interface SessionRowProps extends RowBase {
  title: string;
  kind: "terminal" | "chat" | "agent";
  status: StudioStatusKind;
  meta?: string;
  indent?: number;
  dim?: boolean;
  compact?: boolean;
  statusDot?: boolean;
  /** V1 Agents pane anatomy. Other tree rows keep their existing presentation. */
  agentsPane?: boolean;
  /** Replaces the kind glyph (a pinned master chat shows the globe, Figma 5.1). */
  icon?: LucideIcon;
  /** Inline rename: the label becomes a field while editing. */
  editing?: boolean;
  onRenameCommit?: (name: string) => void;
  /** `via`: "key" (Escape, unchanged Enter) returns focus to the row; "blur" leaves focus where it went. */
  onRenameCancel?: (via: "key" | "blur") => void;
  /** Live process (Figma 95.14): the agent running in it shows its logo; otherwise the program name is grey. */
  agent?: string | null;
  process?: string | null;
  agentSessionTitle?: string | null;
  currentAction?: SidebarCurrentAction | null;
  git?: TreeSession["git"];
  /** Grey text after the title ("· matrix-os", "subagent", "· 3 panes"); wins over the process name. */
  sub?: string;
  /** Split terminal (columns icon) or one of its panes (square icon). */
  variant?: "agent" | "split" | "pane";
  /** A pane that is also an agent's terminal: a small mark linking to the agent. */
  agentLink?: { name: string; agent: string | null };
  /** Tree guides (sidebar-forest `lines`). */
  lines?: readonly boolean[];
  /** The chevron of a row with children (agents, splits) toggles them; the row itself opens its terminal. */
  onToggleChildren?: () => void;
  onOpenTab?: () => void;
  /** Span rules (slice 1b): the computer chip (group spans 2+ computers), "+N" other spaces, "↳ coordinator". */
  computerChip?: string;
  extraSpaces?: number;
  linkTo?: string;
  /** Failed: sits in Needs you with a red mark. */
  failed?: boolean;
  settled?: boolean;
  /** An open PR (Review): the status mark is the pull-request glyph. */
  review?: boolean;
  /** A collapsed row's roll-up ("1 needs you"), read in its accessible name only. */
  rollup?: string;
}

/** A collapsed row's accessible-name tail ("collapsed, 1 needs you, 3 working"); nothing while open (ui-review). */
function rollupName(expanded: boolean | undefined, rollup: string | undefined): string | undefined {
  return expanded === false && rollup ? `collapsed, ${rollup}` : undefined;
}

/** Figma Session row `3031:150`: one status lane, kind icon, title, meta. */
/** Inline rename (Hamed 2026-12-10): Enter saves a changed, non-empty name; Escape or a click away keeps the old one. */
function RenameField({ title, onCommit, onCancel, value: controlled, onValueChange, inputRef, cancelOnBlur = true, onTabForward }: {
  title: string;
  onCommit: (name: string) => void;
  onCancel: (via: "key" | "blur") => void;
  /** Controlled by a computer row whose suggestion chips fill it. */
  value?: string;
  onValueChange?: (value: string) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** False when an enclosing rename area decides (focus moving to its chips keeps editing). */
  cancelOnBlur?: boolean;
  /** Tab (without ⇧) goes here instead of the row's hover buttons: the chip row. */
  onTabForward?: () => void;
}) {
  const [own, setOwn] = useState(title);
  const value = controlled ?? own;
  const setValue = onValueChange ?? setOwn;
  const finish = () => {
    const next = value.trim();
    if (next && next !== title) onCommit(next);
    else onCancel("key");
  };
  return (
    <input
      ref={inputRef}
      className="st-row-rename"
      aria-label={`Rename ${title}`}
      value={value}
      maxLength={120}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        // The tree's arrow/Enter keys must not act while typing a name.
        event.stopPropagation();
        if (event.key === "Enter") { event.preventDefault(); finish(); }
        else if (event.key === "Escape") { event.preventDefault(); onCancel("key"); }
        else if (event.key === "Tab" && !event.shiftKey && onTabForward) { event.preventDefault(); onTabForward(); }
      }}
      // A click elsewhere just closes the field; focus stays where the user put it.
      onBlur={cancelOnBlur ? () => onCancel("blur") : undefined}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    />
  );
}

/** The agent ids the status model reports, as logo kinds ("claude-code" is Claude). */
function logoAgent(agent: string | null | undefined): string | null {
  if (!agent) return null;
  const kind = agent === "claude-code" ? "claude" : agent;
  return isAgentLogoKind(kind) ? kind : null;
}

/** Sidebar row width per nesting level, and the chevron's centre inside a row's left padding. */
const NEST_STEP = 14;
const GUIDE_OFFSET = 6;

/** Figma 95.1 tree lines: one vertical hairline per nesting level, under the parent's chevron. */
function TreeGuides({ lines, indent, agentsPane }: { lines: readonly boolean[]; indent: number; agentsPane?: boolean }) {
  const levels = lines.length;
  return (
    <>
      {lines.map((on, index) => (on ? (
        <span key={index} className="st-tree-line" aria-hidden style={{ left: indent - (levels - index) * NEST_STEP + (agentsPane ? 35 : 8 + GUIDE_OFFSET) }} />
      ) : null))}
    </>
  );
}

/**
 * Slice 3 (Figma 97.2): the kind or agent icon leads, then the title and its muted context; the computer chip (2+
 * computers) and the status mark end the row (needs-you/failed/idle/done dot, working spinner, review PR glyph). No
 * left status dot and no age: `meta` ("Needs you", "Failed", "2m") stays in the accessible name only.
 */
export function SessionRow({
  title, kind, status, meta, indent = 14, dim, compact, statusDot = compact, agentsPane, icon, editing, onRenameCommit, onRenameCancel,
  agent, process, agentSessionTitle, currentAction, git, sub, variant, agentLink, lines, onToggleChildren, onOpenTab, computerChip, extraSpaces, linkTo, failed, settled, review, rollup, ...base
}: SessionRowProps) {
  const logo = logoAgent(agent);
  const Icon = icon ?? (kind === "chat" ? STUDIO_KIND_ICONS.chat : compact ? STUDIO_KIND_ICONS.terminal
    : variant === "split" ? Columns2 : variant === "pane" ? Square : kind === "agent" ? STUDIO_KIND_ICONS.bot : STUDIO_KIND_ICONS.terminal);
  // 95.14: an agent's logo while it runs; a shell or other command keeps >_ and its name in grey.
  const grey = sub ?? (!logo || variant === "pane" ? process ?? undefined : agent ?? undefined);
  const { action, detail } = sidebarSessionDetail({ title, status, agentSessionTitle, currentAction, git });
  const plus = extraSpaces && extraSpaces > 0 ? `+${extraSpaces}` : undefined;
  const displayedStatus = failed ? "failed" : status;
  const showStatus = !agentsPane || displayedStatus === "needs-you" || displayedStatus === "working" || displayedStatus === "failed" || (displayedStatus === "done" && !settled);
  const statusText = statusDot ? statusLabel(displayedStatus) : undefined;
  const accessibleMeta = compact && !failed ? undefined : meta;
  const label = [
    title, detail, agentsPane ? agent ?? process : compact ? process : grey, agentsPane && sub ? sub : undefined,
    linkTo ? `part of ${linkTo}` : undefined, agentLink ? `linked to ${agentLink.name}` : undefined,
    plus ? `in ${extraSpaces} more ${extraSpaces === 1 ? "space" : "spaces"}` : undefined, computerChip ? `on ${computerChip}` : undefined,
    !statusDot && !compact && failed ? "failed" : undefined, review ? "in review" : undefined,
    statusText, accessibleMeta !== statusText ? accessibleMeta : undefined, rollupName(base.expanded, rollup),
  ].filter(Boolean).join(", ");
  const hasChildren = base.expanded !== undefined;
  const tooltip = agentsPane ? [agent, base.tooltip].filter(Boolean).join(" · ") || undefined : base.tooltip;
  const chevron = hasChildren ? (
    <ChevronDown className="st-row-chevron" data-expanded={base.expanded ? "true" : "false"} aria-hidden
      onClick={onToggleChildren ? (event: MouseEvent<SVGSVGElement>) => { event.stopPropagation(); onToggleChildren(); } : undefined} />
  ) : null;
  return (
    <div {...rowProps(base, label)} title={tooltip} className={detail || agentsPane ? "st-row ph-no-capture" : "st-row"}
      data-agents-row={agentsPane ? "" : undefined} data-dim={dim ? "true" : undefined} data-variant={variant}
      data-failed={failed ? "true" : undefined} style={{ ...base.style, paddingLeft: 8 + indent }}>
      {lines && lines.length > 0 ? <TreeGuides lines={lines} indent={indent} agentsPane={agentsPane} /> : null}
      {agentsPane ? <span className="st-agents-chevron" aria-hidden>{chevron}</span> : chevron}
      {kind !== "chat" && !icon && (compact || logo || !variant) ? <HerdrAgentMark agent={agent} size={14} decorative={!agent} />
        : <Icon aria-hidden strokeWidth={1.75} />}
      {editing && onRenameCommit && onRenameCancel
        ? <RenameField title={title} onCommit={onRenameCommit} onCancel={onRenameCancel} />
        : detail ? <span className="st-row-label st-row-label-with-detail">
          <span className="st-row-title">{title}</span>
          <span className="st-row-detail" data-action={action?.state}>{detail}</span>
        </span> : <span className="st-row-label">{title}{grey && !compact && !agentsPane ? <span className="st-row-sub">{` ${grey}`}</span> : null}{linkTo && !compact && !agentsPane ? <span className="st-row-sub">{` ↳ ${linkTo}`}</span> : null}</span>}
      {plus && !editing ? <span className="st-row-plus" aria-hidden>{plus}</span> : null}
      {computerChip && !editing ? <span className="st-row-chip" aria-hidden>{computerChip}</span> : null}
      {agentLink && !editing && !compact ? <span className="st-row-link" title={`Agent ${agentLink.name}`} aria-hidden>{logoAgent(agentLink.agent) ? <PaneAgentMark agent={logoAgent(agentLink.agent)} size={12} /> : <STUDIO_KIND_ICONS.bot strokeWidth={1.75} />}</span> : null}
      {onOpenTab && !editing ? <OpenScopeButton label={`${title} in a tab`} onOpen={onOpenTab} /> : null}
      {editing ? null : (
        <span className="st-row-status" aria-hidden={!agentsPane || !showStatus || undefined}>
          {review && !failed && !statusDot ? <GitPullRequest className="st-shelf-review" strokeWidth={1.75} /> : showStatus ? <Status status={displayedStatus}
            dot={statusDot} ring={agentsPane && displayedStatus === "needs-you"} label={agentsPane && kind === "chat" && displayedStatus === "done" ? "Unread reply" : undefined} /> : null}
        </span>
      )}
      {base.hoverAction}
    </div>
  );
}

export interface SpaceRowProps extends RowBase {
  name: string;
  color: ComputerColor;
  /** Repo or branch (repo-bound), "Herdr" (adopted). */
  meta?: string;
  indent?: number;
}

/** Figma 95.1 space row: a 10 px colored rounded square, the space name, its repo at the end. */
export function SpaceRow({ name, color, meta, indent = 0, ...base }: SpaceRowProps) {
  return (
    <div {...rowProps(base, meta ? `${name}, ${meta}` : name)} data-space="" style={{ ...base.style, paddingLeft: 8 + indent }}>
      <span className="st-space-square" data-color={color} aria-hidden />
      <span className="st-row-label">{name}</span>
      <span className="st-row-spacer" aria-hidden />
      {meta ? <span className="st-row-meta">{meta}</span> : null}
      {base.hoverAction}
    </div>
  );
}

const GROUP_ICONS: Partial<Record<SidebarGroupKind, LucideIcon>> = {
  workspace: Folder,
  project: GitBranch,
  worktree: GitBranch,
  folder: Folder,
  chats: STUDIO_KIND_ICONS.chat,
  unsorted: Inbox,
};

export interface GroupRowProps extends RowBase {
  group: SidebarGroupKind;
  label: string;
  /** Shelves and Herdr groups show their size; lens group headers have none (no roll-up badge). */
  count?: number;
  meta?: string;
  indent?: number;
  /** A space's square accent. */
  color?: SidebarSpaceColor;
  /** A status shelf or status group: its status glyph leads. */
  shelf?: SidebarStatusShelf;
  dimmed?: boolean;
  /** The header's ↗ opens the group's page (Figma 97.2); absent when the host has no page for it. */
  onOpenScope?: () => void;
  /** The hover "+" opens this New… menu for the group's computer/project. */
  newMenu?: readonly MenuSection[];
  /** A collapsed group's roll-up, read in its accessible name only (ui-review). */
  rollup?: string;
}

const SHELF_STATUS: Record<Exclude<SidebarStatusShelf, "review">, StudioStatusKind> = { "needs-you": "needs-you", working: "working", idle: "idle", done: "done" };

/** A shelf's mark (Figma 97.2): the status dot or spinner, or the pull-request glyph for Review. */
function ShelfMark({ shelf }: { shelf: SidebarStatusShelf }) {
  return shelf === "review" ? <GitPullRequest className="st-shelf-review" aria-hidden strokeWidth={1.75} /> : <Status status={SHELF_STATUS[shelf]} />;
}

/**
 * A Then-by-Status shelf subheader (Figma 97.2, slice 3): mark, caption and count, one level under its group. A quiet
 * label, not a tree item: no chevron, no focus, never collapses (the tree wraps it in role="presentation").
 */
export function ShelfHeader({ shelf, label, count, indent = 0 }: { shelf: SidebarStatusShelf; label: string; count?: number; indent?: number }) {
  return (
    <div className="st-shelf-header" data-shelf-header={shelf} style={{ paddingLeft: 8 + indent }}>
      <ShelfMark shelf={shelf} />
      <span className="st-shelf-label">{label}</span>
      {count === undefined ? null : <span className="st-group-count">{count}</span>}
    </div>
  );
}

/** Figma 97.2 "Archive 41": muted text at the end of Live; it opens the archive when the host has one. */
export function ArchiveRow({ count, interactive, ...base }: RowBase & { count: number; interactive: boolean }) {
  const label = `Archive, ${count.toLocaleString("en-US")}`;
  return (
    <div {...rowProps(base, label)} data-archive="" aria-disabled={interactive ? undefined : true} style={{ ...base.style, paddingLeft: 8 }}>
      <span className="st-archive-label">Archive</span>
      <span className="st-group-count">{count.toLocaleString("en-US")}</span>
    </div>
  );
}

/**
 * A group head (95.1b, 97.2): chevron, glyph (space square, status, project/folder/chats), label, then a count only for
 * shelves and Herdr groups, the meta ("3 computers") and the ↗ page button. Clicking the head collapses it.
 */
export function GroupRow({ group, label, count, meta, indent = 0, color, shelf, dimmed, onOpenScope, newMenu, rollup, ...base }: GroupRowProps) {
  const Icon = GROUP_ICONS[group];
  const name = [label, count === undefined ? undefined : String(count), rollupName(base.expanded, rollup)].filter(Boolean).join(", ");
  return (
    <div {...rowProps(base, name)} data-group={group} data-dim={dimmed ? "true" : undefined} style={{ ...base.style, paddingLeft: 6 + indent }}>
      <ChevronDown className="st-row-chevron" data-expanded={base.expanded ? "true" : "false"} aria-hidden />
      {color ? <span className="st-space-square" data-color={color} aria-hidden />
        // A Status-lens group leads with its shelf's mark (Review: the pull-request glyph, Figma 97.2).
        : shelf ? <ShelfMark shelf={shelf} />
        : Icon ? <Icon aria-hidden strokeWidth={1.75} /> : null}
      <span className="st-row-label" data-weight={group === "shelf" ? undefined : "medium"}>{label}</span>
      {count === undefined ? null : <span className="st-group-count">{count}</span>}
      <span className="st-row-spacer" aria-hidden />
      {meta ? <span className="st-row-meta">{meta}</span> : null}
      {newMenu && newMenu.length > 0 ? <RowNewMenu sections={newMenu} label={`New in ${label}`} /> : null}
      {onOpenScope ? <OpenScopeButton label={label} onOpen={onOpenScope} /> : null}
      {base.hoverAction}
    </div>
  );
}

/** A zone (Figma 97.2 "Pinned", "Live"): a quiet, collapsible label. Live shows no count. */
export function ZoneRow({ label, count, showCount, ...base }: RowBase & { label: string; count: number; showCount: boolean }) {
  return (
    <div {...rowProps(base, showCount ? `${label}, ${count}` : label)} data-zone="" style={{ ...base.style, paddingLeft: 8 }}>
      <span className="st-zone-label">{label}</span>
      {showCount ? <span className="st-group-count">{count}</span> : null}
      <ChevronDown className="st-row-chevron st-zone-chevron" data-expanded={base.expanded ? "true" : "false"} aria-hidden />
    </div>
  );
}

const SCOPE_ICONS: Record<string, LucideIcon> = { project: GitBranch, computer: Monitor, folder: Folder, space: Square };

/** A pinned scope in the Pinned zone ("matrix-os project"): opens its page. */
export function ScopeRow({ label, kindLabel, indent = 0, ...base }: RowBase & { label: string; kindLabel: string; indent?: number }) {
  const Icon = SCOPE_ICONS[kindLabel] ?? Square;
  return (
    <div {...rowProps(base, `${label}, ${kindLabel}`)} data-scope="" style={{ ...base.style, paddingLeft: 8 + indent }}>
      <Icon aria-hidden strokeWidth={1.75} />
      <span className="st-row-label">{label}<span className="st-row-sub">{` ${kindLabel}`}</span></span>
    </div>
  );
}

/** Many chats: "Show more" (N hidden) or "Show less", in place. */
export function MoreRow({ hidden, indent = 0, ...base }: RowBase & { hidden: number; indent?: number }) {
  const label = base.expanded ? "Show less" : `Show more (${hidden})`;
  return (
    <div {...rowProps(base, label)} data-more="" style={{ ...base.style, paddingLeft: 8 + indent }}>
      <span className="st-row-label st-row-sub">{label}</span>
    </div>
  );
}

/** Many chats: "N chats · Show all" opens the scope's Chats page; until the host has that page it reads "N chats". */
export function ShowAllRow({ total, indent = 0, interactive, ...base }: RowBase & { total: number; indent?: number; interactive: boolean }) {
  const count = `${total.toLocaleString("en-US")} ${total === 1 ? "chat" : "chats"}`;
  const label = interactive ? `${count} · Show all` : count;
  return (
    <div {...rowProps(base, label)} data-show-all="" aria-disabled={interactive ? undefined : true} style={{ ...base.style, paddingLeft: 8 + indent }}>
      <MessageSquare aria-hidden strokeWidth={1.75} />
      <span className="st-row-label">{label}</span>
      {interactive ? <ArrowUpRight aria-hidden strokeWidth={1.75} /> : null}
    </div>
  );
}

export interface SidebarItemProps extends RowBase {
  label: string;
  lead?: ReactNode;
  meta?: string;
  sub?: string;
  dot?: StudioStatusKind;
  pill?: ReactNode;
}

/** Figma Sidebar item `3179:121530` (one-line; level 1/2; default, hover, selected). */
export function SidebarItem({ label, lead, meta, dot, pill, level = 1, ...base }: SidebarItemProps) {
  return (
    <div {...rowProps({ ...base, level }, label)} style={{ ...base.style, paddingLeft: level === 2 ? 22 : 8 }}>
      {lead}
      <span className="st-row-label">{label}</span>
      {dot ? <Status status={dot} /> : null}
      {pill}
      {meta ? <span className="st-row-meta">{meta}</span> : null}
      {base.hoverAction}
    </div>
  );
}
