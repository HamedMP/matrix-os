import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "../../Button.js";

export interface StudioPageHeaderProps {
  title: string;
  /** "Back to app": returns to the tab the person came from. */
  onBack: () => void;
  /** A count beside the title ("Schedules 5"). */
  count?: number;
  /** Muted words beside the title ("Tasks assigned to you"). */
  subtitle?: string;
  /** Right side of the first row: icon buttons, then the primary action. */
  actions?: ReactNode;
  /** The second row: page tabs or source chips on the left, filters and search on the right. */
  children?: ReactNode;
}

/**
 * Full-page header used by Studio pages opened from the rail (Figma 3e.2 Schedules, 3e.5 Tasks):
 * Back to app, title with a count or subtitle, actions, and an optional row of tabs and filters.
 */
export function StudioPageHeader({ title, onBack, count, subtitle, actions, children }: StudioPageHeaderProps) {
  return (
    <header className="st-page-header">
      <div className="st-page-header-row">
        <Button tone="studio" variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={14} aria-hidden /> Back to app</Button>
        <h1 className="st-page-title">{title}</h1>
        {count !== undefined ? <span className="st-page-count">{count}</span> : null}
        {subtitle ? <span className="st-page-subtitle">{subtitle}</span> : null}
        <span className="st-page-header-spacer" />
        {actions}
      </div>
      {children ? <div className="st-page-header-row st-page-header-tools">{children}</div> : null}
    </header>
  );
}
