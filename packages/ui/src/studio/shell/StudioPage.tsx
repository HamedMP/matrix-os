import { createContext, useContext, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "../../Button.js";

/**
 * The host's "Back to app" for a `page` tab surface (Figma 4.3): returns to the tab shown before the page.
 * Hosts provide it around their tab panels; surface renderers pass it to page surfaces as `onBack`.
 */
export const StudioPageBackContext = createContext<(() => void) | null>(null);

export function useStudioPageBack(): (() => void) | null {
  return useContext(StudioPageBackContext);
}

export interface StudioPageHeaderProps {
  title: ReactNode;
  /** "10 across 3 computers". */
  meta?: ReactNode;
  /** Shown as "Back to app" when the surface is hosted as a page. */
  onBack?: () => void;
  /** Right side: segmented control, scope picker, primary action. */
  actions?: ReactNode;
}

/** A full page's header row (Figma 4.3 `3064:23613`): Back to app · title · meta, actions at the right. */
export function StudioPageHeader({ title, meta, onBack, actions }: StudioPageHeaderProps) {
  return (
    <header className="st-page-header">
      {onBack ? (
        <Button tone="studio" variant="ghost" size="sm" className="st-page-header-back" onClick={onBack}>
          <ArrowLeft aria-hidden />Back to app
        </Button>
      ) : null}
      <h1 className="st-page-header-title">{title}</h1>
      {meta ? <span className="st-page-header-meta">{meta}</span> : null}
      {actions ? <div className="st-page-header-actions">{actions}</div> : null}
    </header>
  );
}
