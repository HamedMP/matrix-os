import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { Icon } from "../foundations/icons";
import { cx } from "../lib/cx";

export type QuotaTone = "ok" | "info" | "warn" | "full";

const QUOTA_FILL: Record<QuotaTone, string> = {
  ok: "bg-status-done",
  info: "bg-status-info",
  warn: "bg-status-needs-you",
  full: "bg-status-failed",
};

/** The tone a usage window reads in: 80% and up warns, 100% is full; below that the provider colour. */
export function quotaTone(percent: number, base: "ok" | "info" = "ok"): QuotaTone {
  if (percent >= 100) return "full";
  if (percent >= 80) return "warn";
  return base;
}

/**
 * Settings/Quota bar (5.5 `3063:19737`): 6px track with the used share and a one-line mono caption
 * ("5h 82% · resets in 1h 12m", "$7.40 of $10 left"). Exposed as a progressbar.
 */
export function QuotaBar({ percent, caption, label, tone = quotaTone(percent), width = 170, className }: {
  percent: number;
  caption: string;
  label: string;
  tone?: QuotaTone;
  width?: number;
  className?: string;
}) {
  const clamped = Math.min(100, Math.max(0, percent));
  return (
    <span className={cx("flex shrink-0 flex-col gap-[5px]", className)} style={{ width }}>
      <span
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(clamped)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="relative h-1.5 w-full overflow-hidden rounded-full bg-sidebar-hover"
      >
        <span className={cx("absolute inset-y-0 left-0 rounded-full", QUOTA_FILL[tone])} style={{ width: `${clamped}%` }} />
      </span>
      <span title={caption} className="type-caption truncate font-mono whitespace-pre text-text-muted">{caption}</span>
    </span>
  );
}

/**
 * Settings/Choice tile (3g.13 `3050:12976`): a selectable card with a preview on top and a label
 * underneath (Mode, Themes, Wallpaper). Selected gets the strong outline and a check.
 * With `description` (the Skins cards), the tag sits on its own line under the label and the
 * description follows in caption text.
 */
export function ChoiceTile({ label, preview, selected, onSelect, tag, description, width, className }: {
  label: string;
  preview: ReactNode;
  selected: boolean;
  onSelect(): void;
  tag?: ReactNode;
  description?: ReactNode;
  width?: number;
  className?: string;
}) {
  if (description !== undefined) {
    return (
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        style={width ? { width } : undefined}
        className={cx(
          "flex flex-col gap-1.5 rounded-lg border bg-surface-base p-1.5 text-left transition-colors duration-100",
          selected ? "border-text-primary shadow-[0_0_0_0.5px_var(--text-primary)]" : "border-border-default hover:border-border-strong",
          className,
        )}
      >
        <span className="block overflow-hidden rounded-md">{preview}</span>
        <span className="flex flex-col items-start gap-1 px-0.5 pb-0.5">
          <span className="flex w-full items-center gap-1">
            <span className="type-small min-w-0 flex-1 truncate text-text-primary">{label}</span>
            {selected ? <span className="text-text-primary"><Icon icon={Check} size={12} /></span> : null}
          </span>
          {tag}
          <span className="type-caption line-clamp-2 text-text-muted">{description}</span>
        </span>
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      style={width ? { width } : undefined}
      className={cx(
        "flex flex-col gap-1.5 rounded-lg border bg-surface-base p-1.5 text-left transition-colors duration-100",
        selected ? "border-text-primary shadow-[0_0_0_0.5px_var(--text-primary)]" : "border-border-default hover:border-border-strong",
        className,
      )}
    >
      <span className="block overflow-hidden rounded-md">{preview}</span>
      <span className="flex items-center gap-1 px-0.5 pb-0.5">
        <span className="type-small min-w-0 flex-1 truncate text-text-primary">{label}</span>
        {tag}
        {selected ? <span className="text-text-primary"><Icon icon={Check} size={12} /></span> : null}
      </span>
    </button>
  );
}

/** Settings/Accent swatch (3g.13): 20px colour dot; the chosen one gets a ring. `color` is a CSS colour value or variable. */
export function Swatch({ color, label, selected, onSelect }: { color: string; label: string; selected: boolean; onSelect(): void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={selected}
      onClick={onSelect}
      className={cx("flex size-6 items-center justify-center rounded-full", selected ? "ring-[1.5px] ring-text-primary" : "hover:ring-1 hover:ring-border-strong")}
    >
      <span className="block size-5 rounded-full" style={{ background: color }} />
    </button>
  );
}

/** Settings/Radio row (5.5 `3063:19850`): 16px radio, title 13 medium, one muted line. Part of a radiogroup. */
export function RadioRow({ title, description, checked, onSelect, disabled = false }: {
  title: string;
  description?: string;
  checked: boolean;
  onSelect(): void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      onClick={onSelect}
      className="flex w-full items-start gap-2.5 rounded-md py-0.5 text-left disabled:opacity-50"
    >
      <span className={cx("mt-px flex size-4 shrink-0 items-center justify-center rounded-full border", checked ? "border-action-primary bg-action-primary" : "border-border-strong bg-surface-base")}>
        {checked ? <span className="size-1.5 rounded-full bg-action-primary-fg" /> : null}
      </span>
      <span className="flex min-w-0 flex-col gap-px">
        <span className="type-body-medium text-text-primary">{title}</span>
        {description ? <span className="type-small text-text-muted">{description}</span> : null}
      </span>
    </button>
  );
}
