import { useId, useState, type ReactNode } from "react";
import { Tooltip } from "radix-ui";
import { Info } from "lucide-react";

export interface InfoTipProps {
  /** The button's accessible name, e.g. "About Supervised". */
  label: string;
  /** The explanation, shown on hover and keyboard focus. Keep it to a sentence or two. */
  children: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
}

/**
 * Figma 88 Studio/Info tip `3386:236729` (icon, hover): a 16 px (i) whose explanation shows in a tooltip on
 * hover or keyboard focus, so surfaces can drop long helper text (less-text copy pass). Works in Studio
 * menus and dialogs because the tooltip portals above them.
 */
export function InfoTip({ label, children, side = "top" }: InfoTipProps) {
  return (
    <Tooltip.Provider delayDuration={300}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <button type="button" className="st-info-tip" aria-label={label}>
            <Info aria-hidden strokeWidth={1.75} />
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="st-info-tip-content" side={side} sideOffset={6} collisionPadding={8}>
            {children}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}

export interface InfoDisclosureProps {
  /** Trigger text; Figma uses "Details". */
  label?: string;
  children: ReactNode;
  defaultOpen?: boolean;
}

/** Figma 88 Studio/Info tip (disclosure): "Details ▸" expands the explanation inline, for text too long for a tip. */
export function InfoDisclosure({ label = "Details", children, defaultOpen = false }: InfoDisclosureProps) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className="st-info-disclosure">
      <button type="button" className="st-info-disclosure-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
        {label} <span aria-hidden>{open ? "▾" : "▸"}</span>
      </button>
      {open ? <div id={id} className="st-info-disclosure-body">{children}</div> : null}
    </div>
  );
}
