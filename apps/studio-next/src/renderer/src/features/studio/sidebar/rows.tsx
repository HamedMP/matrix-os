import { ChevronDown, ChevronRight, Clock, Cloud, Columns2, Ellipsis, ExternalLink, Folder, History, Inbox, Laptop, ListTree, MessageSquare, Monitor, Plus, Search as SearchGlyph, Server, Terminal, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from "react";
import type { LucideIcon } from "lucide-react";
import type { ComputerKind } from "@/platform/computers";
import { formatKeys, IS_MAC } from "@/platform/keys";
import { AgentMark, cx, Dot, Icon, LetterTile, StatusGlyph, type AgentStatus } from "@matrix-os/studio-ui";
import type { SbItem, SidebarRow, StatusBucket } from "./model";
import type { SpaceColor } from "./spaces";

/**
 * Row pieces of the option A sidebar, drawn to Figma 95.16 `3593:444`: 28px rows (computers 30),
 * 6px radius, tree lines on `border/default`, space squares on the terminal palette, 14px marks.
 */

export const SPACE_BG: Record<SpaceColor, string> = {
  yellow: "bg-term-yellow", blue: "bg-term-blue", red: "bg-term-red", green: "bg-term-green", cyan: "bg-term-cyan", magenta: "bg-term-magenta",
};

export function SpaceSquare({ color, size = 10 }: { color: SpaceColor; size?: 8 | 10 }) {
  return <span aria-hidden className={cx("inline-block shrink-0", SPACE_BG[color])} style={{ width: size, height: size, borderRadius: size === 10 ? 3 : 2 }} />;
}

export function computerGlyph(kind: ComputerKind): LucideIcon {
  return kind === "this-mac" ? Laptop : kind === "cloud" ? Monitor : kind === "ssh" ? Server : Cloud;
}

const ROW = "group relative flex w-full shrink-0 items-center rounded-sm text-left outline-none transition-colors duration-100 focus-visible:ring-1 focus-visible:ring-ring";

/** A 14px glyph button that shows on row hover (↗, ⋯, +). */
export function RowIcon({ icon, label, onClick, always = false, buttonRef }: { icon: LucideIcon; label: string; onClick(event: MouseEvent): void; always?: boolean; buttonRef?: Ref<HTMLButtonElement> }) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => { event.stopPropagation(); onClick(event); }}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cx("flex size-[18px] shrink-0 items-center justify-center rounded-[4px] text-text-muted hover:bg-sidebar-selected hover:text-text-primary", !always && "hidden group-hover:flex group-focus-visible:flex group-has-[:focus-visible]:flex")}
    >
      <Icon icon={icon} size={14} />
    </button>
  );
}

export function Head({ row, onAdd, onGroupBy, onHistory, onClear, groupByRef }: {
  row: Extract<SidebarRow, { type: "head" }>; onAdd?(): void; onGroupBy?(event: MouseEvent): void; onHistory?(): void; onClear?(): void; groupByRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <div className="flex h-7 shrink-0 items-center gap-1.5 pr-[3px] pl-2">
      {/* 97.2 zone labels ("Live") are quiet captions; section heads are small-medium. */}
      <span className={cx("shrink-0 whitespace-nowrap", row.label === "Live" ? "type-caption text-text-faint" : "type-small-medium text-text-muted")}>{row.label}</span>
      {row.count !== undefined ? <span className="type-caption shrink-0 text-text-faint">{row.count}</span> : null}
      {row.note ? <span className="type-caption min-w-0 truncate text-text-faint">· {row.note}</span> : null}
      <span className="min-w-px flex-1" />
      {onGroupBy ? <RowIcon always icon={ListTree} label="Group by" onClick={onGroupBy} buttonRef={groupByRef} /> : null}
      {onClear ? <RowIcon always icon={X} label="Clear search" onClick={onClear} /> : null}
      {row.action === "new-space" && onAdd ? <RowIcon always icon={Plus} label="New space" onClick={onAdd} /> : null}
      {row.action === "history" && onHistory ? <RowIcon always icon={History} label="Idle and finished" onClick={onHistory} /> : null}
    </div>
  );
}

function Rollup({ status, count }: { status: AgentStatus; count: number }) {
  if (!count) return null;
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      <StatusGlyph status={status} size={12} />
      <span className="type-caption text-text-muted">{count}</span>
    </span>
  );
}

export function ComputerRow({ row, onToggle, onAdd, onMenu, onOpenTab }: {
  row: Extract<SidebarRow, { type: "computer" }>; onToggle(all: boolean): void; onAdd(event: MouseEvent): void; onMenu(event: MouseEvent): void; onOpenTab?(): void;
}) {
  const { computer, open, rollup, spaces } = row;
  const offline = computer.health === "offline";
  // Failed counts as needs you (Hamed 14:3x), so a collapsed header stays short enough for its name.
  const attention = rollup.needsYou + rollup.failed;
  return (
    <div
      role="treeitem"
      aria-level={1}
      aria-expanded={open}
      aria-label={`${computer.label}${!open && attention ? `, ${attention} need you` : ""}${!open && rollup.working ? `, ${rollup.working} working` : ""}`}
      tabIndex={0}
      onClick={(event) => onToggle(event.altKey)}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onToggle(event.altKey); } }}
      onContextMenu={(event) => { event.preventDefault(); onMenu(event); }}
      className={cx(ROW, "h-[30px] cursor-default gap-1.5 px-1.5 hover:bg-sidebar-hover", offline && "opacity-60")}
    >
      <Icon icon={open ? ChevronDown : ChevronRight} size={12} className="shrink-0 text-text-muted" />
      <Icon icon={computerGlyph(computer.kind)} size={14} className="shrink-0 text-text-primary" />
      <span className="type-small-medium min-w-px flex-1 truncate text-text-primary">{computer.label}</span>
      {/* 95.13: a collapsed computer keeps what needs you and what works, plus how many spaces it holds. */}
      {!open ? (
        <span className="flex shrink-0 items-center gap-1">
          <Rollup status="needs-you" count={attention} />
          <Rollup status="working" count={rollup.working} />
          {spaces ? <span className="type-caption shrink-0 text-text-faint group-focus-visible:hidden group-has-[:focus-visible]:hidden group-hover:hidden" title={`${spaces} space${spaces === 1 ? "" : "s"}`}>{spaces}</span> : null}
        </span>
      ) : null}
      {onOpenTab ? <RowIcon icon={ExternalLink} label={`Open ${computer.label} in a tab`} onClick={onOpenTab} /> : null}
      {!offline ? <RowIcon always icon={Plus} label={`New on ${computer.label}`} onClick={onAdd} /> : null}
      <Dot tone={computer.health === "online" ? "done" : computer.health === "offline" ? "idle" : "working"} size={7} />
    </div>
  );
}

/** In-place text field for rename (F2 / double-click) and a new space's name. */
export function InlineField({ initial, label, onCommit, onCancel, className }: { initial: string; label: string; onCommit(value: string): void; onCancel(): void; className?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const [value, setValue] = useState(initial);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit && value.trim() && value.trim() !== initial) onCommit(value.trim());
    else onCancel();
  };
  return (
    <input
      ref={ref}
      aria-label={label}
      value={value}
      maxLength={120}
      onChange={(event) => setValue(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") finish(true);
        if (event.key === "Escape") finish(false);
      }}
      className={cx("type-body h-[22px] min-w-0 flex-1 rounded-[4px] border border-ring bg-surface-base px-1 text-text-primary outline-none", className)}
    />
  );
}

export function SpaceRow({ row, renaming, onSelect, onOpenTab, onMenu, onRename, onRenameDone, menuRef }: {
  row: Extract<SidebarRow, { type: "space" }>;
  renaming: boolean;
  onSelect(): void; onOpenTab(): void; onMenu(event: MouseEvent): void; onRename(): void; onRenameDone(value: string | null): void;
  menuRef?: Ref<HTMLButtonElement>;
}) {
  const { space, selected, badge } = row;
  // The repo shows when the space's name doesn't already say it (Figma: "factory  matrix-os ↓242").
  const meta = [space.repo && space.repo.toLowerCase() !== space.name.toLowerCase() ? space.repo : "", space.behind ? `↓${space.behind}` : ""].filter(Boolean).join(" ");
  return (
    <div
      role="treeitem"
      aria-level={2}
      aria-selected={selected}
      aria-label={`${space.name} space${badge ? `, ${badge} need attention` : ""}`}
      tabIndex={0}
      onClick={onSelect}
      onDoubleClick={onRename}
      onKeyDown={(event) => keys(event, { enter: onSelect, f2: onRename })}
      onContextMenu={(event) => { event.preventDefault(); onMenu(event); }}
      className={cx(ROW, "h-7 cursor-default gap-[9px] pr-2 pl-[26px]", selected ? "bg-sidebar-selected" : "hover:bg-sidebar-hover")}
    >
      <SpaceSquare color={space.color} />
      {renaming ? (
        <InlineField initial={space.name} label="Space name" onCommit={(value) => onRenameDone(value)} onCancel={() => onRenameDone(null)} />
      ) : (
        <span className={cx(selected ? "type-body-medium" : "type-body", "min-w-px flex-1 truncate text-text-primary")}>{space.name}</span>
      )}
      {!renaming ? (
        <>
          {badge ? <span className="type-caption-medium flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-tint-needs-you px-1 text-tint-text-needs-you group-hover:hidden">{badge}</span> : null}
          {meta ? <span className="type-caption shrink-0 whitespace-nowrap text-text-faint group-focus-visible:hidden group-has-[:focus-visible]:hidden group-hover:hidden">{meta}</span> : null}
          {space.local ? <span className="sr-only">Kept on this device</span> : null}
          <RowIcon icon={ExternalLink} label={`Open ${space.name} in a tab`} onClick={onOpenTab} />
          <RowIcon icon={Ellipsis} label={`${space.name} actions`} onClick={onMenu} buttonRef={menuRef} />
        </>
      ) : null}
    </div>
  );
}

export function SubRow({ label }: { label: string }) {
  return <div className="type-caption flex h-[22px] shrink-0 items-center pt-1 pr-1.5 pl-[26px] text-text-faint">{label}</div>;
}

export function ProjectRow({ row, onSelect, onOpenTab, onMenu }: { row: Extract<SidebarRow, { type: "project" }>; onSelect(): void; onOpenTab(): void; onMenu(event: MouseEvent): void }) {
  const { project, selected, count } = row;
  return (
    <div
      role="treeitem"
      aria-level={2}
      aria-selected={selected}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(event) => keys(event, { enter: onSelect })}
      onContextMenu={(event) => { event.preventDefault(); onMenu(event); }}
      className={cx(ROW, "h-7 cursor-default gap-2 pr-2 pl-[23px]", selected ? "bg-sidebar-selected" : "hover:bg-sidebar-hover")}
    >
      <LetterTile letter={project.letter} />
      <span className={cx(selected ? "type-body-medium" : "type-body", "min-w-px flex-1 truncate text-text-primary")}>{project.name}</span>
      {project.behind ? <span className="type-caption shrink-0 text-text-faint group-focus-visible:hidden group-has-[:focus-visible]:hidden group-hover:hidden">↓{project.behind}</span> : null}
      {count ? <span className="type-caption shrink-0 text-text-muted group-focus-visible:hidden group-has-[:focus-visible]:hidden group-hover:hidden">{count}</span> : null}
      <RowIcon icon={ExternalLink} label={`Open ${project.name} in a tab`} onClick={onOpenTab} />
      <RowIcon icon={Ellipsis} label={`${project.name} actions`} onClick={onMenu} />
    </div>
  );
}

export function Divider() {
  return <div aria-hidden className="flex h-[9px] shrink-0 items-center"><div className="h-px w-full bg-border-default" /></div>;
}

const GROUP_ICON: Record<string, LucideIcon> = { computer: Monitor, folder: Folder, chats: MessageSquare, none: Inbox };
const BUCKET_GLYPH: Record<StatusBucket, AgentStatus> = { "needs-you": "needs-you", working: "working", idle: "idle", done: "done" };

/** 97.2 status subheader inside a group: "● Needs you 1". */
export function StatusSubRow({ row }: { row: Extract<SidebarRow, { type: "status" }> }) {
  return (
    <div className="flex h-6 shrink-0 items-center gap-1.5" style={{ paddingLeft: 8 + 16 * row.offset }}>
      <StatusGlyph status={BUCKET_GLYPH[row.status]} size={12} />
      <span className="type-caption text-text-muted">{row.label}</span>
      <span className="type-caption text-text-faint">{row.count}</span>
    </div>
  );
}

export function GroupRow({ row, onToggle, onOpenTab, onMenu }: { row: Extract<SidebarRow, { type: "group" }>; onToggle(): void; onOpenTab?(): void; onMenu?(event: MouseEvent): void }) {
  return (
    <div
      role="treeitem"
      aria-level={1}
      aria-expanded={row.open}
      aria-label={`${row.label}, ${row.count}`}
      tabIndex={0}
      onClick={onToggle}
      onKeyDown={(event) => keys(event, { enter: onToggle })}
      onContextMenu={(event) => { if (!onMenu) return; event.preventDefault(); onMenu(event); }}
      className={cx(ROW, "h-7 cursor-default gap-1.5 px-2 hover:bg-sidebar-hover")}
    >
      <Icon icon={row.open ? ChevronDown : ChevronRight} size={12} className="shrink-0 text-text-muted" />
      {row.icon === "space" && row.color ? <SpaceSquare color={row.color} />
        : row.icon === "project" ? <LetterTile letter={row.letter ?? row.label.charAt(0)} />
        : row.icon === "status" && row.bucket ? <StatusGlyph status={BUCKET_GLYPH[row.bucket]} size={12} />
        : <Icon icon={GROUP_ICON[row.icon] ?? Folder} size={14} className="shrink-0 text-text-primary" />}
      <span className="type-body-medium min-w-px flex-1 truncate text-text-primary">{row.label}</span>
      {row.meta || !row.quiet ? <span className="type-caption shrink-0 whitespace-nowrap text-text-faint group-focus-visible:hidden group-has-[:focus-visible]:hidden group-hover:hidden">{row.meta ?? row.count}</span> : null}
      {/* 97.2: every scoped header shows its ↗; it only waits for hover when a meta or count sits there. */}
      {onOpenTab ? <RowIcon icon={ExternalLink} label={`Open ${row.label} in a tab`} onClick={onOpenTab} always={Boolean(row.quiet && !row.meta)} /> : null}
      {onMenu ? <RowIcon icon={Ellipsis} label={`${row.label} actions`} onClick={onMenu} /> : null}
    </div>
  );
}

/** Tree lines (Figma "tree line" 10×28): ancestor columns that continue, then this row's elbow. */
function TreeLines({ depth, offset, guides, last }: { depth: number; offset: number; guides: boolean[]; last: boolean }) {
  if (depth === 0) return null;
  const base = 8 + 16 * offset;
  return (
    <>
      {guides.map((on, index) => (on ? <span key={index} aria-hidden className="absolute top-0 h-full w-px bg-border-default" style={{ left: base + 16 * (index + 1) }} /> : null))}
      <span aria-hidden className="relative h-7 w-2.5 shrink-0">
        <span className="absolute top-0 left-0 w-px bg-border-default" style={{ height: last ? 14 : 28 }} />
        <span className="absolute top-[14px] left-0 h-px w-2 bg-border-default" />
      </span>
    </>
  );
}

const indent = (depth: number, offset: number) => 8 + 16 * depth + 16 * offset;

function ItemGlyph({ item }: { item: SbItem }) {
  if (item.agent && item.agent !== "shell") return <AgentMark agent={item.agent} size={14} />;
  return <Icon icon={item.kind === "chat" ? MessageSquare : Terminal} size={14} className="shrink-0 text-text-muted" />;
}

const META_TONE = { faint: "text-text-faint", "needs-you": "text-tint-text-needs-you", failed: "text-tint-text-failed", working: "text-tint-text-working" } as const;

export function ItemRow({ row, renaming, onOpen, onToggle, onMenu, onRename, onRenameDone, select, showProcess = true }: {
  row: Extract<SidebarRow, { type: "item" | "pane" }>;
  renaming: boolean;
  onOpen(): void; onToggle?(): void; onMenu(event: MouseEvent): void; onRename(): void; onRenameDone(value: string | null): void;
  /** Idle 3d+ select mode: a checkbox in place of the status. */
  select?: { checked: boolean; toggle(): void } | null;
  showProcess?: boolean;
}) {
  const { item } = row;
  const pane = row.type === "pane";
  const expandable = row.type === "item" && row.expandable;
  const open = row.type === "item" && row.open;
  const strong = row.type === "item" && row.depth === 0 && expandable;
  const tag = row.type === "item" ? row.tag : undefined;
  // Figma shows an age only on a lead agent; failed rows keep their exit code.
  const meta = item.metaTone === "failed" ? item.meta : strong ? item.meta : undefined;
  return (
    <div
      role="treeitem"
      aria-level={row.depth + 1 + row.offset}
      aria-expanded={expandable ? open : undefined}
      aria-selected={Boolean(item.selected)}
      aria-label={`${item.title}${item.process ? ` ${item.process}` : ""}, ${item.status === "idle" ? "idle" : item.status}`}
      title={item.title}
      tabIndex={0}
      onClick={onOpen}
      onDoubleClick={onRename}
      onKeyDown={(event) => keys(event, { enter: onOpen, f2: onRename, left: expandable && open ? onToggle : undefined, right: expandable && !open ? onToggle : undefined })}
      onContextMenu={(event) => { event.preventDefault(); onMenu(event); }}
      className={cx(ROW, "h-7 cursor-default gap-1.5 pr-2", item.selected ? "bg-sidebar-selected" : "hover:bg-sidebar-hover", item.status === "offline" && "opacity-60")}
      style={{ paddingLeft: indent(row.depth, row.offset) }}
    >
      <TreeLines depth={row.depth} offset={row.offset} guides={row.guides} last={row.last} />
      {expandable ? (
        <button type="button" aria-label={open ? "Collapse" : "Expand"} tabIndex={-1} onClick={(event) => { event.stopPropagation(); onToggle?.(); }} className="flex size-3 shrink-0 items-center justify-center text-text-muted">
          <Icon icon={open ? ChevronDown : ChevronRight} size={12} />
        </button>
      ) : null}
      <ItemGlyph item={item} />
      {renaming ? (
        <InlineField initial={item.title} label="Name" onCommit={(value) => onRenameDone(value)} onCancel={() => onRenameDone(null)} />
      ) : (
        <span className={cx("min-w-px flex-1 truncate", pane ? "type-small text-text-muted" : strong ? "type-body-medium text-text-primary" : "type-body text-text-primary")}>
          {item.title}
          {showProcess && item.process ? <span className="type-small font-normal text-text-faint"> {item.process}</span> : null}
        </span>
      )}
      {tag ? (
        <span className="flex shrink-0 items-center gap-1">
          <SpaceSquare color={tag.color} size={8} />
          <span className="type-caption text-text-faint">{tag.name}</span>
        </span>
      ) : null}
      {meta ? <span className={cx("type-caption shrink-0 whitespace-nowrap", META_TONE[item.metaTone ?? "faint"])}>{meta}</span> : null}
      {row.type === "item" && row.chip ? <span className="type-caption shrink-0 text-text-faint">{row.chip}</span> : null}
      {select ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={select.checked}
          aria-label={`Select ${item.title}`}
          onClick={(event) => { event.stopPropagation(); select.toggle(); }}
          className={cx("flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border", select.checked ? "border-action-primary bg-action-primary" : "border-border-strong bg-surface-base")}
        />
      ) : item.status !== "idle" ? <StatusGlyph status={item.status} /> : null}
    </div>
  );
}

export function SplitRow({ row, onOpen, onToggle }: { row: Extract<SidebarRow, { type: "split" }>; onOpen(): void; onToggle(): void }) {
  return (
    <div
      role="treeitem"
      aria-level={row.depth + 1 + row.offset}
      aria-expanded={row.open}
      aria-selected={Boolean(row.split.selected)}
      aria-label={`${row.split.title}, ${row.count} panes, ${row.status}`}
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => keys(event, { enter: onOpen, left: row.open ? onToggle : undefined, right: row.open ? undefined : onToggle })}
      className={cx(ROW, "h-7 cursor-default gap-1.5 pr-2", row.split.selected ? "bg-sidebar-selected" : "hover:bg-sidebar-hover")}
      style={{ paddingLeft: indent(row.depth, row.offset) }}
    >
      <TreeLines depth={row.depth} offset={row.offset} guides={row.guides} last={row.last} />
      <button type="button" aria-label={row.open ? "Collapse" : "Expand"} tabIndex={-1} onClick={(event) => { event.stopPropagation(); onToggle(); }} className="flex size-3 shrink-0 items-center justify-center text-text-muted">
        <Icon icon={row.open ? ChevronDown : ChevronRight} size={12} />
      </button>
      <Icon icon={Columns2} size={14} className="shrink-0 text-text-muted" />
      <span className="type-body min-w-px flex-1 truncate text-text-primary">
        {row.split.title}<span className="type-small text-text-faint"> {row.count} panes</span>
      </span>
      {row.status !== "idle" ? <StatusGlyph status={row.status} /> : null}
    </div>
  );
}

export function MoreRow({ row, onToggle }: { row: Extract<SidebarRow, { type: "more" }>; onToggle(): void }) {
  return (
    <button type="button" onClick={onToggle} className={cx(ROW, "h-7 gap-1.5 px-2 text-text-muted hover:bg-sidebar-hover")}>
      <Icon icon={Terminal} size={14} className="shrink-0" />
      <span className="type-body truncate">{row.label}</span>
    </button>
  );
}

export function IdleRow({ row, selecting, onToggle, onSelectMode }: { row: Extract<SidebarRow, { type: "idle" }>; selecting: boolean; onToggle(): void; onSelectMode(): void }) {
  return (
    <div
      role="treeitem"
      aria-level={1}
      aria-expanded={row.open}
      tabIndex={0}
      onClick={onToggle}
      onKeyDown={(event) => keys(event, { enter: onToggle })}
      className={cx(ROW, "h-7 cursor-default gap-1.5 pr-1 hover:bg-sidebar-hover")}
      style={{ paddingLeft: 8 + 16 * row.offset }}
    >
      <Icon icon={row.open ? ChevronDown : ChevronRight} size={12} className="shrink-0 text-text-muted" />
      <Icon icon={Clock} size={14} className="shrink-0 text-text-muted" />
      <span className="type-body text-text-muted">Idle 3d+</span>
      <span className="type-caption text-text-faint">{row.count}</span>
      <span className="min-w-px flex-1" />
      {row.open && !selecting ? (
        <button type="button" onClick={(event) => { event.stopPropagation(); onSelectMode(); }} className="type-caption rounded-[4px] px-1.5 py-0.5 text-text-muted hover:bg-sidebar-selected hover:text-text-primary">Select</button>
      ) : null}
    </div>
  );
}

export function EmptyRow({ label }: { label: string }) {
  return <div className="type-caption flex h-7 shrink-0 items-center px-2 text-text-faint">{label}</div>;
}

export function NewSpaceRow({ onCommit, onCancel }: { onCommit(name: string): void; onCancel(): void }) {
  return (
    <div className={cx(ROW, "h-7 gap-[9px] pr-2 pl-[26px]")}>
      <span aria-hidden className="inline-block size-2.5 shrink-0 rounded-[3px] border border-dashed border-border-strong" />
      <InlineField initial="" label="New space name" onCommit={onCommit} onCancel={onCancel} />
    </div>
  );
}

function keys(event: KeyboardEvent, handlers: { enter?: () => void; f2?: () => void; left?: (() => void) | undefined; right?: (() => void) | undefined }): void {
  if (event.target !== event.currentTarget) return;
  if ((event.key === "Enter" || event.key === " ") && handlers.enter) { event.preventDefault(); handlers.enter(); }
  else if (event.key === "F2" && handlers.f2) { event.preventDefault(); handlers.f2(); }
  else if (event.key === "ArrowLeft" && handlers.left) { event.preventDefault(); handlers.left(); }
  else if (event.key === "ArrowRight" && handlers.right) { event.preventDefault(); handlers.right(); }
}

export function SidebarSearch({ value, onChange, onEscape, onEnter, onFocusChange }: { value: string; onChange(value: string): void; onEscape(): void; onEnter(): void; onFocusChange(focused: boolean): void }): ReactNode {
  return (
    <label className="flex h-[30px] w-full shrink-0 items-center gap-1.5 rounded-sm border border-border-default bg-surface-base px-2">
      <Icon icon={SearchGlyph} size={14} className="shrink-0 text-text-muted" />
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => onFocusChange(true)}
        onBlur={() => onFocusChange(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); onEscape(); }
          if (event.key === "Enter") { event.preventDefault(); onEnter(); }
        }}
        placeholder="Search or run"
        aria-label="Search terminals, agents and chats"
        className="type-body min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-faint"
      />
      <span className="type-caption shrink-0 text-text-faint">{formatKeys("mod+k", IS_MAC)}</span>
    </label>
  );
}
