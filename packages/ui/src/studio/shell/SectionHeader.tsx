import type { ReactNode } from "react";

export interface SectionHeaderProps {
  label: string;
  count?: number;
  /** "grouped by computer". */
  note?: string;
  actions?: ReactNode;
  id?: string;
}

/** Figma Section header `3031:101`: label, count, then filter / + actions. */
export function SectionHeader({ label, count, note, actions, id }: SectionHeaderProps) {
  return (
    <div className="st-section-header" id={id} role="presentation">
      <span className="st-section-header-label">{label}</span>
      {count !== undefined ? <span className="st-section-header-count">{count}</span> : null}
      {note ? <span className="st-section-header-note">{note}</span> : null}
      <span className="st-section-header-spacer" />
      {actions}
    </div>
  );
}
