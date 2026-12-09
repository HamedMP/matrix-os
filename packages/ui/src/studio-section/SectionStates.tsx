import type { ReactNode } from "react";
import { AlertTriangle, Info, type LucideIcon } from "lucide-react";
import { Button } from "../Button.js";
import { Tooltip } from "../Tooltip.js";
import { EmptyState } from "../studio/shell/EmptyState.js";

/** `(i)`: details on demand instead of on the canvas (quality bar §10). */
export function InfoTip({ label }: { label: string }) {
  return (
    <Tooltip content={label} tone="studio" position="bottom">
      <button type="button" className="sx-info" aria-label={label}><Info aria-hidden strokeWidth={1.75} /></button>
    </Tooltip>
  );
}

/** Skeleton rows, rendered only once a load has run past 150 ms. */
export function SectionLoading({ slow, label, rows = 3 }: { slow: boolean; label: string; rows?: number }) {
  return (
    <div className="sx-loading" role="status" aria-busy="true" aria-label={label}>
      {slow ? Array.from({ length: rows }, (_, index) => <span key={index} className="sx-skeleton" />) : null}
    </div>
  );
}

/** A load failed with nothing cached: say so and offer Retry. */
export function SectionError({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <EmptyState icon={AlertTriangle} title={title} description="Check the connection, then retry."
      actions={<Button tone="studio" variant="secondary" size="sm" onClick={onRetry}>Retry</Button>} />
  );
}

/** A refresh failed but cached data is still shown. */
export function SectionStaleBanner({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="sx-banner" role="status">
      <AlertTriangle aria-hidden strokeWidth={1.75} />
      <span>{text}</span>
      <Button tone="studio" variant="ghost" size="sm" onClick={onRetry}>Retry</Button>
    </div>
  );
}

export interface SectionPageProps {
  icon?: LucideIcon;
  title: string;
  /** One short line (≤ 8 words). */
  subtitle?: string;
  info?: string;
  actions?: ReactNode;
  tabs?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  testId?: string;
}

/** Page frame shared by the section skeletons: header, optional tabs, body and an optional right column. */
export function SectionPage({ icon: Icon, title, subtitle, info, actions, tabs, aside, children, testId }: SectionPageProps) {
  return (
    <div className="sx-page st-root" data-testid={testId}>
      <div className="sx-main">
        <header className="sx-head">
          {Icon ? <Icon className="sx-head-icon" aria-hidden strokeWidth={1.75} /> : null}
          <h1 className="sx-title">{title}</h1>
          {subtitle ? <span className="sx-subtitle">{subtitle}</span> : null}
          {info ? <InfoTip label={info} /> : null}
          <span className="sx-spacer" />
          {actions}
        </header>
        {tabs ? <div className="sx-tabs">{tabs}</div> : null}
        <div className="sx-body">{children}</div>
      </div>
      {aside ? <aside className="sx-aside">{aside}</aside> : null}
    </div>
  );
}
