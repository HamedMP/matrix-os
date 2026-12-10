import type { ReactNode } from "react";

export interface StudioSubheaderProps {
  /** Omitted when the hosted surface hides its title. */
  title?: ReactNode;
  /** Project and computer labels; empty parts are dropped and the rest join with " · ". */
  context?: ReadonlyArray<string | null | undefined> | string;
  actions?: ReactNode;
  /** Space kept clear on the right, e.g. for a surface's right pane. */
  rightInset?: number;
  label?: string;
  /**
   * `overlay` (Electron): drawn over the band the hosted WorkTab reserves at its top.
   * `flow` (Web): takes its own 40 px row (Figma 3b.2/4.2), so the hosted surface reserves nothing.
   */
  layout?: "overlay" | "flow";
}

/**
 * The single subheader of a hosted Chat tab (D38, Figma 3b.2 `3036:826`). Both hosts render it; the
 * hosted surface publishes its title and actions into it and draws no subheader of its own.
 */
export function StudioSubheader({ title, context, actions, rightInset = 0, label = "Chat", layout = "overlay" }: StudioSubheaderProps) {
  const parts = typeof context === "string" ? [context] : context ?? [];
  const contextLabel = parts.filter((part): part is string => typeof part === "string" && part.length > 0).join(" · ");
  return (
    <header className="st-surface-subheader" data-layout={layout} role="group" aria-label={label} style={{ right: `${rightInset}px` }}>
      {title === undefined ? null : <span className="st-surface-subheader-title">{title}</span>}
      {contextLabel ? <span className="st-surface-subheader-context">{contextLabel}</span> : null}
      <span className="st-surface-subheader-actions">{actions}</span>
    </header>
  );
}
