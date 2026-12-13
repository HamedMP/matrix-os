import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export const SIDEBAR_CLOSE_MS = 240;

/**
 * Closing the sidebar (Hamed 2026-12-13: an instant close felt harsh). The grid still snaps, so a terminal resizes
 * once instead of every frame, but the main area's left edge then moves from where it was to the rail (a clip, so
 * the right side stays still) over the sidebar, whose contents fade out under it. When the title row also goes away (compact chrome, a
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
    if (document.documentElement.dataset.libraryInput==="keyboard" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    // Only the left (and top) edge moves: the area is already laid out at its new size, and a clip that starts at its
    // old edge opens to nothing, so the right side never moves (Hamed 2026-12-13).
    const clip = getComputedStyle(element).clipPath;
    const current = /inset\(([\d.]+)px [\d.]+px [\d.]+px ([\d.]+)px/.exec(clip ?? "");
    const fromTop = dy + (current ? Number(current[1]) : 0);
    const fromLeft = dx + (current ? Number(current[2]) : 0);
    for (const animation of element.getAnimations()) animation.cancel();
    element.animate(
      [{ clipPath: `inset(${Math.max(0, fromTop)}px 0px 0px ${Math.max(0, fromLeft)}px round 12px)` }, { clipPath: "inset(0px 0px 0px 0px round 12px)" }],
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
