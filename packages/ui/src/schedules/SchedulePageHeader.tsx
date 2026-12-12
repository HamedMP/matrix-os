import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "../Button.js";

export interface SchedulePageHeaderProps {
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
 * The two-row header of Figma 3e.2 Schedules and 3e.5 Tasks: Back to app, title with a count or subtitle and
 * actions, then tabs or source chips with filters and search. Moves to the shared Studio page header once
 * that one grows a second row.
 */
export function SchedulePageHeader({ title, onBack, count, subtitle, actions, children }: SchedulePageHeaderProps) {
  return (
    <header className="sch-header">
      <div className="sch-header-row">
        <Button tone="studio" variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={14} aria-hidden /> Back to app</Button>
        <h1 className="sch-header-title">{title}</h1>
        {count !== undefined ? <span className="st-page-count sch-header-count">{count}</span> : null}
        {subtitle ? <span className="sch-header-subtitle">{subtitle}</span> : null}
        <span className="sch-header-spacer" />
        {actions}
      </div>
      {children ? <div className="sch-header-row sch-header-tools">{children}</div> : null}
    </header>
  );
}
