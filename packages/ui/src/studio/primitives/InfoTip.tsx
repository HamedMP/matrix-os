import { useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, Info } from "lucide-react";
import { cn } from "../../cn.js";

type Side = "top" | "bottom" | "left" | "right";

export interface StudioInfoTipProps {
  /** Accessible name of the (i) trigger, e.g. "About invites". */
  label: string;
  /** An existing glyph or chip that carries the detail instead of the default (i). */
  trigger?: ReactNode;
  /** The detail shown on hover and keyboard focus. */
  children: ReactNode;
  /** Preferred side; Figma's hover state opens to the right. Flips when that edge has no room. */
  position?: Side;
  className?: string;
}

const GAP = 8;
const SHOW_DELAY_MS = 300;
/** Time to move the pointer from the icon onto the bubble (WCAG 1.4.13 hoverable). */
const HIDE_GRACE_MS = 150;
/** Matches `.st-infotip-bubble` max-width; decides a flip before the bubble is measured. */
const BUBBLE_MAX_WIDTH = 260;
const BUBBLE_EST_HEIGHT = 80;
const OPPOSITE: Record<Side, Side> = { right: "left", left: "right", top: "bottom", bottom: "top" };
const noSubscribe = () => () => undefined;
/** True in the browser, false while server rendering: the portal needs `document.body`. */
const useCanPortal = () => useSyncExternalStore(noSubscribe, () => true, () => false);

function placement(rect: DOMRect, preferred: Side): { side: Side; style: CSSProperties } {
  const vw = window.innerWidth, vh = window.innerHeight;
  const fits: Record<Side, boolean> = {
    right: rect.right + GAP + BUBBLE_MAX_WIDTH <= vw,
    left: rect.left - GAP - BUBBLE_MAX_WIDTH >= 0,
    top: rect.top - GAP - BUBBLE_EST_HEIGHT >= 0,
    bottom: rect.bottom + GAP + BUBBLE_EST_HEIGHT <= vh,
  };
  const side = fits[preferred] || !fits[OPPOSITE[preferred]] ? preferred : OPPOSITE[preferred];
  const midX = rect.left + rect.width / 2, midY = rect.top + rect.height / 2;
  const style: CSSProperties =
    side === "right" ? { left: rect.right + GAP, top: midY, transform: "translateY(-50%)" }
      : side === "left" ? { right: vw - rect.left + GAP, top: midY, transform: "translateY(-50%)" }
        : side === "top" ? { left: midX, bottom: vh - rect.top + GAP, transform: "translateX(-50%)" }
          : { left: midX, top: rect.bottom + GAP, transform: "translateX(-50%)" };
  return { side, style };
}

/**
 * Figma 88 `Studio/Info tip` (3386:236729), states `icon` and `hover` (3386:236720): a 16 px (i) trigger
 * whose detail shows in a raised bubble beside it on hover and keyboard focus. The bubble is portaled so
 * scrolling pages can't clip it, wraps at 260 px, can be hovered, and Escape dismisses it without also
 * closing the dialog or menu around it (WCAG 1.4.13). Use it to move secondary copy out of the way.
 */
export function StudioInfoTip({ label, trigger, children, position = "right", className }: StudioInfoTipProps) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(false);
  const canPortal = useCanPortal();
  const [place, setPlace] = useState<{ side: Side; style: CSSProperties }>({ side: position, style: {} });

  const clear = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const measure = () => {
    if (triggerRef.current) setPlace(placement(triggerRef.current.getBoundingClientRect(), position));
  };
  const show = () => { clear(); measure(); setOpen(true); };
  const showLater = () => { clear(); timer.current = setTimeout(show, SHOW_DELAY_MS); };
  const hide = () => { clear(); setOpen(false); };
  const hideLater = () => { clear(); timer.current = setTimeout(hide, HIDE_GRACE_MS); };

  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);
  useEffect(() => {
    if (!open) return undefined;
    // Dismiss from anywhere, and stop this Escape so the dialog or menu around the tip stays open.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
    };
    const reposition = () => {
      if (triggerRef.current) setPlace(placement(triggerRef.current.getBoundingClientRect(), position));
    };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open, position]);

  const bubble = (
    <div id={id} role="tooltip" className="st-infotip-bubble" data-side={place.side} hidden={!open} style={place.style}
      onMouseEnter={clear} onMouseLeave={hideLater}>
      {children}
    </div>
  );
  return (
    <span className={cn("st-infotip", className)}>
      <button ref={triggerRef} type="button" className="st-infotip-trigger" aria-label={label} aria-describedby={id}
        onMouseEnter={showLater} onMouseLeave={hideLater} onFocus={show} onBlur={hide}>
        {trigger ?? <Info aria-hidden strokeWidth={1.75} />}
      </button>
      {canPortal ? createPortal(bubble, document.body) : null}
    </span>
  );
}

export interface StudioInfoDisclosureProps {
  /** The trigger text; "Details" in Figma. */
  label?: string;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}

/**
 * Figma 88 `Studio/Info tip`, state `disclosure` (3386:236727): "Details ▸" reveals the detail in place.
 * The body exists only while open, and `aria-controls` names it only then.
 */
export function StudioInfoDisclosure({ label = "Details", children, defaultOpen = false, className }: StudioInfoDisclosureProps) {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className={cn("st-disclosure", className)}>
      <button type="button" className="st-disclosure-trigger" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((value) => !value)}>
        {label}<Chevron aria-hidden strokeWidth={1.75} />
      </button>
      {open ? <div id={id} className="st-disclosure-body">{children}</div> : null}
    </div>
  );
}

/** WS-3's names for the same primitive (one implementation; `side` is the preferred side). */
export interface InfoTipProps { label: string; children: ReactNode; side?: Side }
export function InfoTip({ label, children, side }: InfoTipProps) {
  return <StudioInfoTip label={label} position={side}>{children}</StudioInfoTip>;
}
export type InfoDisclosureProps = Omit<StudioInfoDisclosureProps, "className">;
export function InfoDisclosure(props: InfoDisclosureProps) {
  return <StudioInfoDisclosure {...props} />;
}
