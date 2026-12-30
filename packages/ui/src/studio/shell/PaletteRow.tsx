import type { LucideIcon } from "lucide-react";
import { Kbd } from "../primitives/Kbd.js";

export interface PaletteRowProps {
  id: string;
  icon?: LucideIcon;
  label: string;
  /** Project and computer context ("matrix-os · Main computer"). */
  context?: string;
  shortcut?: string;
  selected: boolean;
  onSelect: () => void;
  onHover?: () => void;
}

/** Figma Palette row `3032:473`: one section style, no inner focus ring. */
export function PaletteRow({ id, icon: Icon, label, context, shortcut, selected, onSelect, onHover }: PaletteRowProps) {
  return (
    <div id={id} role="option" aria-selected={selected} className="st-palette-row" onClick={onSelect} onMouseMove={onHover}>
      {Icon ? <Icon aria-hidden strokeWidth={1.75} /> : null}
      <span>{label}</span>
      <span className="st-palette-row-context">{context}</span>
      {selected ? <Kbd shortcut="↵" raw /> : shortcut ? <Kbd shortcut={shortcut} /> : null}
    </div>
  );
}
