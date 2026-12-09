import type { ReactNode } from "react";
import { cx } from "@matrix-os/studio-ui";

/** Section heading above a settings card (3g.1 "Harnesses and model routes"): 15 semibold, 12 muted line, action right. */
export function SectionHead({ title, description, action, id }: { title: string; description?: ReactNode; action?: ReactNode; id?: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h2 id={id} className="type-heading m-0 text-text-primary">{title}</h2>
        {description ? <p className="type-small m-0 text-text-muted">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}

/** The grouped surface every settings card uses (radius 12, hairline); rows separate with hairlines. */
export function Card({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div role={label ? "group" : undefined} aria-label={label} className={cx("overflow-hidden rounded-[12px] border border-border-default bg-surface-base [&>*:last-child]:border-b-0", className)}>
      {children}
    </div>
  );
}

/** A section: heading (8px) card. Sections stack 28px apart. */
export function Section({ title, description, action, children, className }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cx("flex flex-col gap-2", className)}>
      <SectionHead title={title} description={description} action={action} />
      {children}
    </section>
  );
}

/** Loading rows while a cold provider snapshot arrives: same height as real rows, no layout jump. */
export function SkeletonRows({ count, height = 44 }: { count: number; height?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} aria-hidden className="flex items-center gap-3 border-b border-border-default px-4" style={{ height }}>
          <span className="size-4 rounded-[4px] bg-sidebar-hover" />
          <span className="h-2.5 w-24 rounded-full bg-sidebar-hover" />
          <span className="h-2.5 w-40 rounded-full bg-surface-hover" />
        </div>
      ))}
    </>
  );
}
