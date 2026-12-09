/**
 * Where the minimized rabbit sits (Figma 18.5, 3084:32551). Pure geometry, shared by
 * Web and Electron. A placement is either free (offsets from its nearest corner, so
 * it stays put when the window resizes) or tucked into an edge with half the bubble
 * showing (a fraction along that edge, so it follows the edge on resize).
 */
export type RabbitEdge = "left" | "right" | "top" | "bottom";
export type MatrixAgentView = "studio" | "desktop" | "canvas";

export type RabbitPlacement =
  | { kind: "free"; x: "left" | "right"; y: "top" | "bottom"; dx: number; dy: number }
  | { kind: "tucked"; edge: RabbitEdge; along: number };

export interface Size { width: number; height: number }
export interface Point { left: number; top: number }
export interface Rect extends Point, Size {}

/** 48 px flat bubble (Q9/Q45, accepted). */
export const RABBIT_SIZE = 48;
/** Snap zones light up within 96 px of an edge. */
export const SNAP_ZONE = 96;
/** Coyote margin: a release up to 24 px outside a zone still snaps. */
export const SNAP_COYOTE = 24;
export const EDGE_MARGIN = 8;
export const CORNER_GAP = 24;
/**
 * Default height above the bottom edge: clear of the support launcher and the
 * first-run onboarding card, which both sit in the bottom-right corner.
 */
export const DEFAULT_BOTTOM_CLEARANCE = 112;
export const KEY_STEP = 8;
export const KEY_STEP_LARGE = 32;
/** Pointer travel before a press becomes a drag; below it a release is a click. */
export const DRAG_THRESHOLD = 4;

export const DEFAULT_RABBIT_PLACEMENT: RabbitPlacement = Object.freeze({ kind: "free", x: "right", y: "bottom", dx: CORNER_GAP, dy: DEFAULT_BOTTOM_CLEARANCE });

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

/** The on-screen top-left for a placement, always inside the viewport (half-in when tucked). */
export function resolveRabbitPoint(placement: RabbitPlacement, viewport: Size, size = RABBIT_SIZE): Point & { tucked: RabbitEdge | null } {
  const maxLeft = viewport.width - size - EDGE_MARGIN;
  const maxTop = viewport.height - size - EDGE_MARGIN;
  if (placement.kind === "tucked") {
    const along = clamp(finite(placement.along, 0.5), 0, 1);
    const half = size / 2;
    if (placement.edge === "left" || placement.edge === "right") {
      const top = clamp(EDGE_MARGIN + along * (maxTop - EDGE_MARGIN), EDGE_MARGIN, maxTop);
      return { left: placement.edge === "left" ? -half : viewport.width - half, top, tucked: placement.edge };
    }
    const left = clamp(EDGE_MARGIN + along * (maxLeft - EDGE_MARGIN), EDGE_MARGIN, maxLeft);
    return { left, top: placement.edge === "top" ? -half : viewport.height - half, tucked: placement.edge };
  }
  const left = placement.x === "left" ? finite(placement.dx) : viewport.width - size - finite(placement.dx);
  const top = placement.y === "top" ? finite(placement.dy) : viewport.height - size - finite(placement.dy);
  return { left: clamp(left, EDGE_MARGIN, maxLeft), top: clamp(top, EDGE_MARGIN, maxTop), tucked: null };
}

/** The edge whose snap zone the bubble is in while dragging, or null. */
export function snapEdgeAt(point: Point, viewport: Size, size = RABBIT_SIZE, margin = 0): RabbitEdge | null {
  const zone = SNAP_ZONE + margin;
  const distances: Array<[RabbitEdge, number]> = [
    ["left", point.left],
    ["right", viewport.width - (point.left + size)],
    ["top", point.top],
    ["bottom", viewport.height - (point.top + size)],
  ];
  let best: [RabbitEdge, number] | null = null;
  for (const entry of distances) {
    if (entry[1] <= zone && (!best || entry[1] < best[1])) best = entry;
  }
  return best ? best[0] : null;
}

/** Free placement anchored to the corner nearest the bubble's center. */
export function freePlacementAt(point: Point, viewport: Size, size = RABBIT_SIZE): RabbitPlacement {
  const left = clamp(point.left, EDGE_MARGIN, viewport.width - size - EDGE_MARGIN);
  const top = clamp(point.top, EDGE_MARGIN, viewport.height - size - EDGE_MARGIN);
  const x = left + size / 2 < viewport.width / 2 ? "left" : "right";
  const y = top + size / 2 < viewport.height / 2 ? "top" : "bottom";
  return {
    kind: "free", x, y,
    dx: Math.round(x === "left" ? left : viewport.width - size - left),
    dy: Math.round(y === "top" ? top : viewport.height - size - top),
  };
}

/** Where a drop lands: tucked into the nearest edge inside the zone (plus coyote margin), else free. */
export function releasePlacement(point: Point, viewport: Size, size = RABBIT_SIZE): RabbitPlacement {
  const edge = snapEdgeAt(point, viewport, size, SNAP_COYOTE);
  if (!edge) return freePlacementAt(point, viewport, size);
  const vertical = edge === "left" || edge === "right";
  const span = vertical ? viewport.height - size - 2 * EDGE_MARGIN : viewport.width - size - 2 * EDGE_MARGIN;
  const offset = (vertical ? point.top : point.left) - EDGE_MARGIN;
  const along = span > 0 ? clamp(offset / span, 0, 1) : 0.5;
  return { kind: "tucked", edge, along: Math.round(along * 1000) / 1000 };
}

/** Arrow keys move the focused bubble (Shift = 32 px). Moving out of a tuck frees it. */
export function nudgePlacement(placement: RabbitPlacement, key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", large: boolean, viewport: Size, size = RABBIT_SIZE): RabbitPlacement {
  const step = large ? KEY_STEP_LARGE : KEY_STEP;
  const current = resolveRabbitPoint(placement, viewport, size);
  const start = { left: clamp(current.left, EDGE_MARGIN, viewport.width - size - EDGE_MARGIN), top: clamp(current.top, EDGE_MARGIN, viewport.height - size - EDGE_MARGIN) };
  const dx = key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0;
  const dy = key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0;
  return freePlacementAt({ left: start.left + dx, top: start.top + dy }, viewport, size);
}

/** Bounded, validated parse of a stored placement; anything else is the default. */
export function parseRabbitPlacement(value: unknown): RabbitPlacement {
  if (!value || typeof value !== "object") return DEFAULT_RABBIT_PLACEMENT;
  const record = value as Record<string, unknown>;
  const num = (input: unknown, max: number) => (typeof input === "number" && Number.isFinite(input) && input >= 0 && input <= max ? input : null);
  if (record.kind === "tucked" && ["left", "right", "top", "bottom"].includes(record.edge as string)) {
    const along = num(record.along, 1);
    if (along !== null) return { kind: "tucked", edge: record.edge as RabbitEdge, along };
  }
  if (record.kind === "free" && (record.x === "left" || record.x === "right") && (record.y === "top" || record.y === "bottom")) {
    const dx = num(record.dx, 10_000);
    const dy = num(record.dy, 10_000);
    if (dx !== null && dy !== null) return { kind: "free", x: record.x, y: record.y, dx, dy };
  }
  return DEFAULT_RABBIT_PLACEMENT;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

/**
 * Where the attention peek goes beside the bubble: toward the screen's center first,
 * and never over any avoided rect (the composer). Null when no spot fits.
 */
/**
 * Where a short hint ("Release to snap right", "Tucked into the edge") goes: below the bubble,
 * or above it when there is no room below (a rabbit at the bottom edge), always on screen.
 */
export function placeHint(bubble: Point, hint: Size, viewport: Size, gap = 6, margin = 8): Point {
  const below = bubble.top + RABBIT_SIZE + gap;
  const top = below + hint.height <= viewport.height - margin ? below : bubble.top - gap - hint.height;
  const left = bubble.left + RABBIT_SIZE / 2 - hint.width / 2;
  return {
    left: Math.round(Math.min(Math.max(margin, left), viewport.width - margin - hint.width)),
    top: Math.round(Math.min(Math.max(margin, top), viewport.height - margin - hint.height)),
  };
}

export function placePeek(rabbit: Rect, peek: Size, viewport: Size, avoid: readonly Rect[], gap = 10): Point | null {
  const centerX = rabbit.left + rabbit.width / 2;
  const centerY = rabbit.top + rabbit.height / 2;
  const besideY = clamp(centerY - peek.height / 2, EDGE_MARGIN, viewport.height - peek.height - EDGE_MARGIN);
  const besideX = clamp(centerX - peek.width / 2, EDGE_MARGIN, viewport.width - peek.width - EDGE_MARGIN);
  const leftOf = { left: rabbit.left - gap - peek.width, top: besideY };
  const rightOf = { left: rabbit.left + rabbit.width + gap, top: besideY };
  const above = { left: besideX, top: rabbit.top - gap - peek.height };
  const below = { left: besideX, top: rabbit.top + rabbit.height + gap };
  const horizontal = centerX > viewport.width / 2 ? [leftOf, rightOf] : [rightOf, leftOf];
  const vertical = centerY > viewport.height / 2 ? [above, below] : [below, above];
  for (const point of [...horizontal, ...vertical]) {
    const rect = { ...point, ...peek };
    const inside = rect.left >= 0 && rect.top >= 0 && rect.left + rect.width <= viewport.width && rect.top + rect.height <= viewport.height;
    if (inside && !avoid.some((other) => overlaps(rect, other))) return point;
  }
  return null;
}
