import type { ReactNode } from "react";

export interface SectionHeaderProps {
  label: string;
  labelTag?: "span" | "h2";
  count?: number;
  /** "grouped by computer". */
  note?: string;
  actions?: ReactNode;
  id?: string;
}

/** Figma Section header `3031:101`: label, count, then filter / + actions. */
export function SectionHeader({ label, labelTag: Label = "span", count, note, actions, id }: SectionHeaderProps) {
  return (
    <div className="st-section-header" id={id} role="presentation">
      <Label className="st-section-header-label">{label}</Label>
      {count !== undefined ? <span className="st-section-header-count">{count}</span> : null}
      {note ? <span className="st-section-header-note">{note}</span> : null}
      <span className="st-section-header-spacer" />
      {actions}
    </div>
  );
}
