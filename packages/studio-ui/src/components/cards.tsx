import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Icon } from "../foundations/icons";
import { cx } from "../lib/cx";
import { StatusGlyph, type AgentStatus } from "./status";

/** Grouped settings card (radius 12, hairline). Rows inside separate with hairlines. */
export function SettingsCard({ title, description, children, className }: { title?: string; description?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("flex flex-col gap-2", className)}>
      {title ? (
        <header className="flex flex-col gap-0.5 px-1">
          <h3 className="type-body-strong m-0 text-text-primary">{title}</h3>
          {description ? <p className="type-small m-0 text-text-muted">{description}</p> : null}
        </header>
      ) : null}
      <div className="overflow-hidden rounded-[12px] border border-border-default bg-surface-base [&>*:last-child]:border-b-0">{children}</div>
    </section>
  );
}

/**
 * Studio/Settings row (3032:559): title 13 medium, description 12 muted, control right-aligned.
 * `control` takes a Switch, Select, Button, or use `value` + `onOpen` for the chevron variant.
 */
export function SettingsRow({ title, description, control, value, onOpen, className }: {
  title: string;
  description?: ReactNode;
  control?: ReactNode;
  value?: string;
  onOpen?(): void;
  className?: string;
}) {
  const text = (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="type-body-medium text-text-primary">{title}</span>
      {description ? <span className="type-small text-text-muted">{description}</span> : null}
    </span>
  );
  const box = "flex w-full items-center gap-4 border-b border-border-default px-4 py-3 text-left";
  if (onOpen) {
    return (
      <button type="button" onClick={onOpen} className={cx(box, "hover:bg-surface-hover", className)}>
        {text}
        <span className="flex shrink-0 items-center gap-1.5 text-text-muted">
          {value ? <span className="type-body">{value}</span> : null}
          <Icon icon={ChevronRight} size={14} />
        </span>
      </button>
    );
  }
  return (
    <div className={cx(box, className)}>
      {text}
      {control ? <span className="flex shrink-0 items-center">{control}</span> : null}
    </div>
  );
}

/** Studio/Template card (3032:567): starting points for schedules and rabbits. Overline category, title, one-line description. */
export function TemplateCard({ category, title, description, onSelect, className }: { category: string; title: string; description: string; onSelect?(): void; className?: string }) {
  const body = (
    <>
      <span className="type-overline text-text-faint">{category}</span>
      <span className="type-body-medium text-text-primary">{title}</span>
      <span className="type-small text-text-muted">{description}</span>
    </>
  );
  const box = cx("flex flex-col items-start gap-1 rounded-lg border border-border-default bg-surface-base px-3.5 py-3 text-left", className);
  return onSelect ? (
    <button type="button" onClick={onSelect} className={cx(box, "hover:border-border-strong hover:bg-surface-hover")}>
      {body}
    </button>
  ) : (
    <div className={box}>{body}</div>
  );
}

/**
 * Studio/Terminal card (3031:478): rich card for the Agents feed. Status + title, meta right
 * (time, Needs you, failed time in red), agent + computer line, then the last meaningful output
 * line in mono. `unread` outlines a finished card whose result is waiting.
 */
export function TerminalCard({ title, status, meta, mark, where, lastLine, selected = false, unread = false, onSelect, className }: {
  title: string;
  status: AgentStatus;
  meta?: string;
  mark?: ReactNode;
  where: string;
  lastLine?: string;
  selected?: boolean;
  unread?: boolean;
  onSelect?(): void;
  className?: string;
}) {
  const metaClass = status === "needs-you" ? "text-tint-text-needs-you" : status === "failed" ? "text-tint-text-failed" : "text-text-faint";
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected || undefined}
      className={cx(
        "flex w-full flex-col gap-1 rounded-lg border px-3 py-2 text-left",
        selected ? "bg-sidebar-selected" : "bg-surface-base hover:bg-surface-hover",
        unread ? "border-status-done" : selected ? "border-transparent" : "border-border-default",
        status === "offline" && "opacity-50",
        className,
      )}
    >
      <span className="flex w-full items-center gap-2">
        <StatusGlyph status={status} />
        <span className="type-body-medium min-w-0 flex-1 truncate text-text-primary">{title}</span>
        {meta ? <span className={cx("type-caption shrink-0", metaClass)}>{meta}</span> : null}
      </span>
      <span className="flex items-center gap-1.5 pl-[22px]">
        {mark}
        <span className="type-small truncate text-text-muted">{where}</span>
      </span>
      {lastLine ? <span className="type-mono truncate pl-[22px] text-text-faint">{lastLine}</span> : null}
    </button>
  );
}

/** Discover/Stat tile (3203:6667): overline label, 24px metric, one muted line. */
export function StatTile({ label, value, sub, className }: { label: string; value: string; sub?: string; className?: string }) {
  return (
    <div className={cx("flex w-[200px] flex-col gap-1 rounded-lg border border-border-default bg-surface-base p-4", className)}>
      <span className="type-overline text-text-faint">{label}</span>
      <span className="type-metric text-text-primary">{value}</span>
      {sub ? <span className="type-small text-text-muted">{sub}</span> : null}
    </div>
  );
}
