/**
 * The left sidebar's width (drag the handle on its right edge). Figma's column is 260 px; the
 * bounds keep the lens bar on one line at the narrow end and the main card usable at the wide end.
 */
export const SIDEBAR_WIDTH = { min: 220, max: 480, default: 260, step: 16 } as const;

/** A whole-pixel width inside the bounds; anything that isn't a number becomes the default. */
export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return SIDEBAR_WIDTH.default;
  return Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, Math.round(value)));
}

/** The width while dragging: where the drag started plus how far the pointer has moved. */
export function dragSidebarWidth(startWidth: number, startX: number, clientX: number): number {
  return clampSidebarWidth(startWidth + clientX - startX);
}

/** The separator's keys (←/→ by 16 px, Home/End to the bounds, Enter back to the default); null for any other key. */
export function sidebarWidthForKey(width: number, key: string): number | null {
  switch (key) {
    case "ArrowLeft": return clampSidebarWidth(width - SIDEBAR_WIDTH.step);
    case "ArrowRight": return clampSidebarWidth(width + SIDEBAR_WIDTH.step);
    case "Home": return SIDEBAR_WIDTH.min;
    case "End": return SIDEBAR_WIDTH.max;
    case "Enter": return SIDEBAR_WIDTH.default;
    default: return null;
  }
}

/** A saved width, clamped to today's bounds; undefined when it isn't something the shell wrote. */
export function restoreSidebarWidth(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? clampSidebarWidth(value) : undefined;
}
