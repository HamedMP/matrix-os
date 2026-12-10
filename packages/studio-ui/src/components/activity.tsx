import type { ButtonHTMLAttributes, KeyboardEvent, ReactNode } from "react";
import { cx } from "../lib/cx";
import { Pill, type PillTone } from "./badges";

/**
 * Filter chip (Agents › Activity filters 3442:238698): 25px pill on the sunken surface, 12 medium muted;
 * the active chip fills with the primary action colour. `outline`: inactive chips are hairline-bordered on the
 * base surface (Tasks source chips, 3e.5 `3045:9368`). `tag`: 20px square tags with the brand fill when active
 * (Running · Browsers 4, 84.15 `3283:211915`).
 */
export function FilterChip({ label, selected = false, variant = "sunken", className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { label: string; selected?: boolean; variant?: "sunken" | "outline" | "tag" }) {
  if (variant === "tag") {
    return (
      <button
        type="button"
        aria-pressed={selected}
        className={cx(
          "type-caption-medium inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-sm px-1.5",
          selected ? "bg-brand-accent text-brand-on-accent" : "bg-surface-sunken text-text-muted hover:bg-surface-hover hover:text-text-primary",
          className,
        )}
        {...rest}
      >
        {label}
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={cx(
        "type-small-medium inline-flex h-[25px] shrink-0 items-center whitespace-nowrap rounded-full px-2.5",
        selected ? "bg-action-primary text-action-primary-fg"
          : variant === "outline" ? "border border-border-default bg-surface-base text-text-muted hover:bg-surface-hover hover:text-text-primary"
            : "bg-surface-sunken text-text-muted hover:bg-surface-hover hover:text-text-primary",
        className,
      )}
      {...rest}
    >
      {label}
    </button>
  );
}

export type InboxRowTone = "needs-you" | "failed" | "info";

/** Border for an inbox row: the selected row takes its kind's colour at 1.5px, others the hairline. */
export function inboxRowBorder(selected: boolean, tone: InboxRowTone): string {
  if (!selected) return "rounded-lg border border-border-default";
  if (tone === "failed") return "border-[1.5px] border-status-failed";
  if (tone === "needs-you") return "border-[1.5px] border-status-needs-you";
  return "border-[1.5px] border-ring";
}

/**
 * Agents/Inbox row (3314:223965; 34.4, 3c.3, 90.x): icon + context + pill, a 14 medium title, a 13 muted
 * line and fixed actions. Kinds pick the pill; the selected row is outlined in its kind's colour.
 * The whole row selects (Enter/Space too); action buttons inside keep their own clicks.
 */
export function InboxRow({ lead, context, pill, title, label, line, actions, selected = false, tone = "needs-you", onSelect, className }: {
  lead?: ReactNode;
  context: ReactNode;
  pill?: { label: string; tone: PillTone } | null;
  /** The 14 medium title line; omit for compact info rows whose context already names them. */
  title?: string;
  /** Accessible name when there is no title. */
  label?: string;
  line?: ReactNode;
  actions?: ReactNode;
  selected?: boolean;
  tone?: InboxRowTone;
  onSelect?(): void;
  className?: string;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect?.();
    }
  };
  return (
    <article
      aria-label={title || label}
      aria-current={selected || undefined}
      tabIndex={onSelect ? 0 : undefined}
      onClick={onSelect}
      onKeyDown={onSelect ? onKeyDown : undefined}
      className={cx("flex flex-col gap-1.5 bg-surface-base px-4 py-3.5", onSelect && "cursor-default", inboxRowBorder(selected, tone), className)}
    >
      <div className="flex items-center gap-2">
        {lead ? <span className="inline-flex size-4 shrink-0 items-center justify-center text-text-muted">{lead}</span> : null}
        <span className="type-small min-w-0 truncate text-text-muted">{context}</span>
        <span className="min-w-0 flex-1" />
        {pill ? <Pill tone={pill.tone}>{pill.label}</Pill> : null}
      </div>
      {title ? <span className="text-[14px] leading-[18px] font-medium text-text-primary">{title}</span> : null}
      {line ? <span className="type-body text-text-muted">{line}</span> : null}
      {actions ? <div className="flex items-center gap-2 pt-1" onClick={(event) => event.stopPropagation()}>{actions}</div> : null}
    </article>
  );
}
