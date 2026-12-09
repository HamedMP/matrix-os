import { ChevronDown, ChevronRight, Terminal } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { GlyphIcon, Icon, type Glyph } from "../foundations/icons";
import { cx } from "../lib/cx";
import { Kbd } from "./badges";
import { StatusGlyph, type AgentStatus } from "./status";

/** Selected rows get a soft fill, hover a lighter one. Shared by every sidebar row. */
export const ROW_STATE = "hover:bg-sidebar-hover aria-[current=true]:bg-sidebar-selected aria-selected:bg-sidebar-selected";

type RowButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { selected?: boolean };

function rowProps({ selected, className, ...rest }: RowButtonProps, base: string) {
  return {
    type: "button" as const,
    "aria-current": selected ? (true as const) : undefined,
    className: cx(base, ROW_STATE, className),
    ...rest,
  };
}

/**
 * Studio/Section header (3031:119): sidebar group label (12 medium, muted) with a count and quiet
 * actions on the right (24px icon buttons).
 */
export function SectionHeader({ label, count, actions, collapsed, onToggle, className }: {
  label: string;
  count?: number | string;
  actions?: ReactNode;
  collapsed?: boolean;
  onToggle?(): void;
  className?: string;
}) {
  const title = (
    <>
      <span className="type-small-medium text-text-muted">{label}</span>
      {count !== undefined ? <span className="type-caption text-text-faint">{count}</span> : null}
    </>
  );
  return (
    <div className={cx("flex h-7 items-center gap-1.5 pr-1 pl-2", className)}>
      {onToggle ? (
        <button type="button" aria-expanded={!collapsed} onClick={onToggle} className="flex items-center gap-1.5 rounded-sm">
          {title}
        </button>
      ) : (
        title
      )}
      <span className="min-w-0 flex-1" />
      {actions}
    </div>
  );
}

/** Letter tile used by project rows (16px, hairline, 11 medium). Keeps scan speed without logos. */
export function LetterTile({ letter, size = 16 }: { letter: string; size?: 16 | 20 | 24 }) {
  return (
    <span className="type-caption-medium inline-flex shrink-0 items-center justify-center rounded-[4px] border border-border-default bg-surface-base text-text-primary" style={{ width: size, height: size }}>
      {letter.slice(0, 1)}
    </span>
  );
}

/** Studio/Project row (3031:147): one row per project. Chevron, letter tile, name (13 medium), meta (branch or machine). */
export function ProjectRow({ name, meta, letter, expanded = true, onToggle, ...rest }: RowButtonProps & {
  name: string;
  meta?: string;
  letter?: string;
  expanded?: boolean;
  onToggle?(): void;
}) {
  return (
    <button {...rowProps(rest, "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left")} aria-expanded={expanded}>
      <span
        aria-hidden
        onClick={(event) => {
          if (!onToggle) return;
          event.stopPropagation();
          onToggle();
        }}
        className="inline-flex size-3 shrink-0 items-center justify-center text-text-muted"
      >
        <Icon icon={expanded ? ChevronDown : ChevronRight} size={12} />
      </span>
      <LetterTile letter={letter ?? name.slice(0, 1).toLowerCase()} />
      <span className="type-body-medium min-w-0 flex-1 truncate text-text-primary">{name}</span>
      {meta ? <span className="type-caption shrink-0 text-text-faint">{meta}</span> : null}
    </button>
  );
}

/**
 * Studio/Session row (3031:316): a terminal tab or chat under a project. 28px, status lane first
 * so attention scans down one column. Needs you / Failed tint the meta; offline rows sit at 60%.
 */
export function SessionRow({ title, status, icon = Terminal, lead, meta, indent = 22, ...rest }: RowButtonProps & {
  title: string;
  status: AgentStatus;
  icon?: Glyph;
  /** Replaces the kind glyph (for example an AgentMark). */
  lead?: ReactNode;
  meta?: string;
  indent?: number;
}) {
  const metaTone = status === "needs-you" ? "type-caption-medium text-tint-text-needs-you" : status === "failed" ? "type-caption text-tint-text-failed" : "type-caption text-text-faint";
  const fallbackMeta = status === "needs-you" ? "Needs you" : status === "done" ? "Done" : status === "offline" ? "Offline" : undefined;
  return (
    <button {...rowProps(rest, cx("flex h-7 w-full items-center gap-2 rounded-md pr-2 text-left", status === "offline" && "opacity-60"))} style={{ paddingLeft: indent }}>
      <StatusGlyph status={status} />
      {lead ?? <GlyphIcon glyph={icon} size={14} className="text-text-muted" />}
      <span className="type-body min-w-0 flex-1 truncate text-text-primary">{title}</span>
      {meta ?? fallbackMeta ? <span className={cx("shrink-0", metaTone)}>{meta ?? fallbackMeta}</span> : null}
    </button>
  );
}

/**
 * Studio/Sidebar item (3179:121531): rows in the Apps, Rabbits and Brain sidebars.
 * One-line (28px) or two-line (42px, 26px lead), level 2 indents to 24px. Selected label turns medium.
 */
export function SidebarItem({ label, sub, lead, icon, meta, pill, dot, level = 1, ...rest }: RowButtonProps & {
  label: string;
  sub?: string;
  lead?: ReactNode;
  icon?: Glyph;
  meta?: string;
  pill?: ReactNode;
  /** Small dot after the label (unread, live). */
  dot?: ReactNode;
  level?: 1 | 2;
}) {
  const twoLine = Boolean(sub);
  const leadNode = lead ?? (icon ? <GlyphIcon glyph={icon} size={twoLine ? 20 : 16} className="text-text-muted" /> : null);
  return (
    <button
      {...rowProps(rest, cx("group flex w-full items-center gap-2 rounded-md py-[5px] pr-2 text-left", twoLine ? "h-[42px]" : "h-7", level === 2 ? "pl-6" : "pl-2"))}
    >
      {leadNode ? <span className={cx("inline-flex shrink-0 items-center justify-center", twoLine ? "size-[26px]" : "size-4")}>{leadNode}</span> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={cx("type-body truncate text-text-primary", rest.selected && "font-medium")}>{label}</span>
          {dot}
        </span>
        {sub ? <span className="type-caption truncate text-text-muted">{sub}</span> : null}
      </span>
      {pill}
      {meta ? <span className="type-caption shrink-0 text-text-faint">{meta}</span> : null}
    </button>
  );
}

/** Studio/Settings nav item (3032:518): 30px rows in the Settings sidebar. Optional tag (BETA, NEW). */
export function SettingsNavItem({ label, icon, tag, ...rest }: RowButtonProps & { label: string; icon: Glyph; tag?: string }) {
  return (
    <button {...rowProps(rest, "flex h-[30px] w-full items-center gap-2.5 rounded-md px-2 text-left")}>
      <GlyphIcon glyph={icon} size={16} className="text-text-muted" />
      <span className="type-body min-w-0 flex-1 truncate text-text-primary">{label}</span>
      {tag ? <span className="type-caption-medium shrink-0 text-text-faint">{tag}</span> : null}
    </button>
  );
}

/**
 * Studio/Palette row (3032:492): ⌘K rows, 32px: icon, label, context (muted), shortcut.
 * Highlight follows the keyboard; `shortcut` ("↵") shows on the highlighted row only, `keys`
 * (an action's own shortcut, "⌘T") shows always (3b.9 `3037:3696` Actions).
 */
export function PaletteRow({ label, context, icon, lead, shortcut = "↵", keys, highlighted = false, onSelect, onHover, id }: {
  label: string;
  context?: string | undefined;
  icon?: Glyph | undefined;
  lead?: ReactNode;
  shortcut?: string | null;
  keys?: string | null | undefined;
  highlighted?: boolean;
  onSelect(): void;
  /** Pointer moved over the row: lets the list move its keyboard highlight here. */
  onHover?: (() => void) | undefined;
  id?: string | undefined;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={highlighted}
      onClick={onSelect}
      onPointerMove={onHover}
      className={cx("flex h-8 cursor-default items-center gap-2.5 rounded-md px-2.5", highlighted ? "bg-surface-hover" : onHover ? undefined : "hover:bg-surface-hover")}
    >
      {lead ?? (icon ? <GlyphIcon glyph={icon} size={16} className="shrink-0 text-text-muted" /> : null)}
      <span className="type-body max-w-[75%] min-w-0 shrink-0 truncate text-text-primary">{label}</span>
      <span className="type-small min-w-0 flex-1 truncate text-text-faint">{context}</span>
      {keys ? <Kbd>{keys}</Kbd> : shortcut && highlighted ? <Kbd>{shortcut}</Kbd> : null}
    </div>
  );
}
