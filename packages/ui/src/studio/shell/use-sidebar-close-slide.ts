import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export const SIDEBAR_CLOSE_MS = 240;

/**
 * Closing the sidebar (Hamed 2026-12-13: an instant close felt harsh). The grid still snaps, so a terminal resizes
 * once instead of every frame, but the main area then slides from where it was to its new place (FLIP, transform
 * only) over the sidebar, whose contents fade out under it. When the title row also goes away (compact chrome, a
 * render later), the slide continues from wherever the card is. Returns true while the sidebar is closing.
 */
export function useSidebarCloseSlide(main: RefObject<HTMLElement | null>, collapsed: boolean, compact: boolean, width: number): boolean {
  const last = useRef<{ x: number; y: number } | null>(null);
  const prev = useRef({ collapsed, compact });
  const [closing, setClosing] = useState(false);
  useLayoutEffect(() => {
    const element = main.current;
    if (!element) return;
    const position = { x: element.offsetLeft, y: element.offsetTop };
    const before = last.current;
    last.current = position;
    const changed = prev.current.collapsed !== collapsed || prev.current.compact !== compact;
    const closingNow = collapsed && !prev.current.collapsed;
    prev.current = { collapsed, compact };
    if (!before || !changed || typeof element.animate !== "function") return;
    const dx = before.x - position.x;
    const dy = before.y - position.y;
    if (dx <= 0 && dy <= 0) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const transform = getComputedStyle(element).transform;
    const current = transform && transform !== "none" ? new DOMMatrixReadOnly(transform) : { m41: 0, m42: 0 };
    for (const animation of element.getAnimations()) animation.cancel();
    element.animate(
      [{ transform: `translate(${dx + current.m41}px, ${dy + current.m42}px)` }, { transform: "translate(0px, 0px)" }],
      { duration: SIDEBAR_CLOSE_MS, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
    if (closingNow) setClosing(true);
  }, [main, collapsed, compact, width]);
  useEffect(() => {
    if (!closing) return undefined;
    const timer = window.setTimeout(() => setClosing(false), SIDEBAR_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [closing]);
  return closing;
}
