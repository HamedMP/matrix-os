import { Columns2, Maximize2, Minimize2, Rows2, Terminal, X } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { GlyphIcon, Icon, type Glyph } from "../foundations/icons";
import { cx } from "../lib/cx";
import { IconButton } from "./button";
import { Spinner, StatusGlyph, type AgentStatus } from "./status";

/**
 * Studio/Rail button (3031:66): 40px rail, 32px targets, 16px glyph. Active = selected fill +
 * primary glyph. Dot badge = something needs you.
 */
export const RailButton = forwardRef<HTMLButtonElement, {
  icon: Glyph;
  label: string;
  active?: boolean;
  badge?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">>(function RailButton({ icon, label, active = false, badge = false, className, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={badge ? `${label}, needs you` : label}
      title={label}
      aria-current={active ? "page" : undefined}
      className={cx(
        "relative inline-flex size-8 shrink-0 items-center justify-center rounded-md transition-colors duration-100",
        active ? "bg-sidebar-selected text-text-primary" : "text-text-muted hover:bg-sidebar-hover",
        className,
      )}
      {...rest}
    >
      <GlyphIcon glyph={icon} size={16} />
      {badge ? <span aria-hidden className="absolute top-[7px] right-[7px] size-1.5 rounded-full bg-status-needs-you ring-[1.5px] ring-surface-chrome" /> : null}
    </button>
  );
});

export type TabBadge = "none" | "dirty" | "working" | "needs-you" | "done";

/**
 * Studio/Tab (3031:632): 28px pill tabs on the base surface. Active = soft fill. Badge shows unsaved
 * (dirty) or agent status; close appears on active and hover. `computer` takes the section 89 mark or chip.
 */
export function Tab({ label, icon = Terminal, lead, badge = "none", computer, active = false, onSelect, onClose, closeLabel, className, id, controls }: {
  label: string;
  icon?: Glyph;
  lead?: ReactNode;
  badge?: TabBadge;
  computer?: ReactNode;
  active?: boolean;
  onSelect(): void;
  onClose?(): void;
  closeLabel?: string;
  className?: string;
  id?: string;
  controls?: string;
}) {
  return (
    <div
      className={cx(
        "group relative flex h-7 shrink-0 items-center gap-1.5 rounded-md pr-1.5 pl-2.5",
        active ? "bg-sidebar-hover" : "hover:bg-surface-hover",
        className,
      )}
      onAuxClick={(event) => {
        if (event.button === 1 && onClose) onClose();
      }}
    >
      <button
        type="button"
        role="tab"
        id={id}
        aria-selected={active}
        aria-controls={controls}
        onClick={onSelect}
        className="absolute inset-0 rounded-md"
        aria-label={label}
      />
      <span className={cx("pointer-events-none relative flex items-center gap-1.5", active ? "text-text-primary" : "text-text-muted")}>
        {lead ?? <GlyphIcon glyph={icon} size={14} />}
        <span className="type-body whitespace-nowrap">{label}</span>
        <TabBadgeGlyph badge={badge} />
        {computer}
      </span>
      {onClose ? (
        <button
          type="button"
          aria-label={closeLabel ?? `Close ${label}`}
          onClick={onClose}
          className={cx(
            "relative inline-flex size-4 items-center justify-center rounded-sm text-text-muted hover:bg-sidebar-selected hover:text-text-primary",
            active ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
          )}
        >
          <Icon icon={X} size={12} />
        </button>
      ) : null}
    </div>
  );
}

function TabBadgeGlyph({ badge }: { badge: TabBadge }) {
  if (badge === "none") return null;
  if (badge === "working") return <Spinner size={12} />;
  const color = badge === "dirty" ? "var(--text-primary)" : `var(--status-${badge})`;
  return <span aria-label={badge === "dirty" ? "Unsaved" : badge === "done" ? "Done" : "Needs you"} role="img" className="inline-block size-1.5 shrink-0 rounded-full" style={{ background: color }} />;
}

/** The plain computer chip inside a tab (3088:39309): monitor glyph + name on the sunken surface. */
export function TabComputerChip({ name, icon }: { name: string; icon: Glyph }) {
  return (
    <span className="inline-flex h-4 items-center gap-[3px] rounded-sm bg-surface-sunken px-[5px] text-text-faint">
      <GlyphIcon glyph={icon} size={9} />
      <span className="type-caption">{name}</span>
    </span>
  );
}

export type StatusTone = "default" | "ok" | "warn" | "error" | "accent";

const STATUS_ICON_TONE: Record<StatusTone, string> = {
  default: "text-text-muted",
  ok: "text-status-done",
  warn: "text-status-working",
  error: "text-status-failed",
  accent: "text-brand-accent",
};

/**
 * Studio/Status item (3031:671): 24px segments, 11px. Left: computer + connection.
 * Right: agents, ports, usage, palette hint. Clickable when `onClick` is set.
 */
export function StatusBarItem({ label, icon, lead, tone = "default", onClick, title, className }: {
  label: ReactNode;
  icon?: Glyph;
  lead?: ReactNode;
  tone?: StatusTone;
  onClick?(): void;
  title?: string;
  className?: string;
}) {
  const body = (
    <>
      {lead ?? (icon ? <GlyphIcon glyph={icon} size={12} className={STATUS_ICON_TONE[tone]} /> : null)}
      <span className="type-caption whitespace-nowrap text-text-muted">{label}</span>
    </>
  );
  const box = cx("inline-flex h-6 shrink-0 items-center gap-[5px] rounded-sm px-1.5", className);
  return onClick ? (
    <button type="button" title={title} onClick={onClick} className={cx(box, "hover:bg-sidebar-hover")}>
      {body}
    </button>
  ) : (
    <span title={title} className={box}>
      {body}
    </span>
  );
}

/**
 * Studio/Pane header (3034:888): each split pane has its own 30px header: status, harness,
 * name (mono), cwd · branch, machine, then split right / split down / zoom / close.
 * Unfocused panes recede to the sunken surface with a muted name.
 */
export function PaneHeader({ title, path, status, mark, machine, focused = true, zoomed = false, onSplitRight, onSplitDown, onZoom, onClose, className }: {
  /** The pane name; a node (e.g. an inline rename field) is allowed. */
  title: ReactNode;
  path?: string;
  status: AgentStatus;
  mark?: ReactNode;
  machine?: ReactNode;
  focused?: boolean;
  zoomed?: boolean;
  onSplitRight?(): void;
  onSplitDown?(): void;
  onZoom?(): void;
  onClose?(): void;
  className?: string;
}) {
  return (
    <div className={cx("flex h-[30px] shrink-0 items-center gap-2 border-b border-border-default pr-1 pl-2.5", focused ? "bg-surface-base" : "bg-surface-sunken", className)}>
      <StatusGlyph status={status} />
      {mark}
      <span className={cx("type-mono-medium shrink-0", focused ? "text-text-primary" : "text-text-muted")}>{title}</span>
      <span className="type-mono min-w-0 flex-1 truncate text-text-faint">{path}</span>
      {machine}
      {onSplitRight ? <IconButton icon={Columns2} label="Split right" onClick={onSplitRight} /> : null}
      {onSplitDown ? <IconButton icon={Rows2} label="Split down" onClick={onSplitDown} /> : null}
      {onZoom ? <IconButton icon={zoomed ? Minimize2 : Maximize2} label={zoomed ? "Restore pane" : "Zoom pane"} onClick={onZoom} /> : null}
      {onClose ? <IconButton icon={X} label="Close pane" onClick={onClose} /> : null}
    </div>
  );
}
