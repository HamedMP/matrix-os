import type { ReactNode } from "react";
import { cx } from "@matrix-os/studio-ui";

/** Content header (L6.2 3185:127141): 48px, title + muted subtitle, actions on the right. */
export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border-default pr-3 pl-5">
      <h1 className="type-body-medium m-0 shrink-0 text-text-primary">{title}</h1>
      {subtitle ? <span className="type-small min-w-0 truncate text-text-muted">{subtitle}</span> : null}
      <span className="min-w-0 flex-1" />
      {children}
    </header>
  );
}

/** A bordered card (15.1 / 15.2): base surface, hairline, radius 10. */
export function Card({ children, className, as: As = "div", label }: { children: ReactNode; className?: string; as?: "div" | "section" | "li"; label?: string }) {
  return (
    <As aria-label={label} className={cx("rounded-lg border border-border-default bg-surface-base", className)}>
      {children}
    </As>
  );
}

/** Capability chip on a person card (15.1 3081:30157): 22px, hairline, 11 medium muted. */
export function TagChip({ children }: { children: string }) {
  return <span className="type-caption-medium inline-flex h-[22px] shrink-0 items-center rounded-[11px] border border-border-default px-2 text-text-muted">{children}</span>;
}

/** Card section title (15.2): 13 medium. */
export function CardTitle({ children }: { children: ReactNode }) {
  return <h2 className="type-body-medium m-0 text-text-primary">{children}</h2>;
}
