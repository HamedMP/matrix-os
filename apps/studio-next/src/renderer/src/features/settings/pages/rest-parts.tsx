import type { ReactNode } from "react";
import { cx, ErrorBanner, Icon, type Glyph } from "@matrix-os/studio-ui";

/**
 * Pieces the Account / Billing / Organization / Identity / System pages share (Figma 3g.14–3g.18):
 * the 74px header card (40px mark, 15 semibold name, 12 muted line, action right) and the 57px
 * list row with a 28px icon tile.
 */
export function HeaderCard({ mark, title, titleTrail, line, actions, label }: { mark: ReactNode; title: string; titleTrail?: ReactNode; line?: ReactNode; actions?: ReactNode; label?: string }) {
  return (
    <section aria-label={label ?? title} className="flex min-h-[74px] items-center gap-3 rounded-[12px] border border-border-default bg-surface-base px-4 py-4">
      {mark}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="type-heading truncate text-text-primary">{title}</span>
          {titleTrail}
        </span>
        {line ? <span className="type-small truncate text-text-muted">{line}</span> : null}
      </div>
      {actions ? <span className="flex shrink-0 items-center gap-2">{actions}</span> : null}
    </section>
  );
}

/** The plan header (3g.16): a 20px title instead of 15, same card. */
export function PlanCard({ title, titleTrail, line, actions }: { title: string; titleTrail?: ReactNode; line?: ReactNode; actions?: ReactNode }) {
  return (
    <section aria-label={`${title} plan`} className="flex min-h-[84px] items-center gap-3 rounded-[12px] border border-border-default bg-surface-base px-5 py-4">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="type-title truncate text-text-primary">{title}</span>
          {titleTrail}
        </span>
        {line ? <span className="type-small truncate text-text-muted">{line}</span> : null}
      </div>
      {actions ? <span className="flex shrink-0 items-center gap-2">{actions}</span> : null}
    </section>
  );
}

export function IconTile({ icon }: { icon: Glyph }) {
  return (
    <span aria-hidden className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border-default bg-surface-sunken text-text-primary">
      <Icon icon={icon} size={14} />
    </span>
  );
}

export function ListRow({ icon, lead, title, sub, trail, className }: { icon?: Glyph; lead?: ReactNode; title: ReactNode; sub?: ReactNode; trail?: ReactNode; className?: string }) {
  return (
    <div className={cx("flex min-h-[57px] items-center gap-3 border-b border-border-default px-4 py-2", className)}>
      {lead ?? (icon ? <IconTile icon={icon} /> : null)}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-body-medium truncate text-text-primary">{title}</span>
        {sub ? <span className="type-small truncate text-text-muted">{sub}</span> : null}
      </span>
      {trail ? <span className="flex shrink-0 items-center gap-2">{trail}</span> : null}
    </div>
  );
}

/** One calm line inside a card while data is missing or failed. */
export function CardNote({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "error" }) {
  return tone === "error"
    ? <div className="p-3"><ErrorBanner message={typeof children === "string" ? children : "Something went wrong."} /></div>
    : <p className="type-small m-0 px-4 py-4 text-text-muted">{children}</p>;
}
