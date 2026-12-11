import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: string;
  actions?: ReactNode;
  align?: "start" | "center";
  children?: ReactNode;
}

/** Figma Empty state `3032:443`: icon + headline + description + CTA. Never a spinner. */
export function EmptyState({ icon: Icon, title, description, actions, align = "center", children }: EmptyStateProps) {
  return (
    <section className="st-empty" data-align={align} aria-label={title}>
      {Icon ? <span className="st-empty-glyph" aria-hidden><Icon strokeWidth={1.75} /></span> : null}
      <div>
        <h2 className="st-empty-title">{title}</h2>
        {description ? <p className="st-empty-desc">{description}</p> : null}
      </div>
      {actions ? <div className="st-empty-actions" data-studio-nav="">{actions}</div> : null}
      {children}
    </section>
  );
}
