import { useId, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { Tooltip } from "../../Tooltip.js";
import { cn } from "../../cn.js";

export interface StudioInfoTipProps {
  /** Accessible name of the (i) trigger, e.g. "About invites". */
  label: string;
  /** The detail shown on hover and keyboard focus. */
  children: ReactNode;
  position?: "top" | "bottom" | "left" | "right";
  className?: string;
}

/**
 * Figma 88 `Studio/Info tip` (3386:236729), states `icon` and `hover`: a 16 px (i) trigger whose detail
 * shows in a raised bubble on hover and keyboard focus. Escape dismisses it. Use it to move secondary
 * copy out of the way (less-text copy pass).
 */
export function StudioInfoTip({ label, children, position = "top", className }: StudioInfoTipProps) {
  const id = useId();
  return (
    <Tooltip tone="studio" tooltipId={id} position={position} content={children} className={cn("st-infotip", className)}>
      <button type="button" className="st-infotip-trigger" aria-label={label} aria-describedby={id}>
        <Info aria-hidden strokeWidth={1.75} />
      </button>
    </Tooltip>
  );
}

export interface StudioInfoDisclosureProps {
  /** The trigger text; "Details" in Figma. */
  label?: string;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}

/** Figma 88 `Studio/Info tip`, state `disclosure`: "Details ▸" reveals the detail in place. */
export function StudioInfoDisclosure({ label = "Details", children, defaultOpen = false, className }: StudioInfoDisclosureProps) {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={cn("st-disclosure", className)}>
      <button type="button" className="st-disclosure-trigger" aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
        {label} {open ? "▾" : "▸"}
      </button>
      {open ? <div id={id} className="st-disclosure-body">{children}</div> : null}
    </div>
  );
}
