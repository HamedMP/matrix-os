"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  DRAG_THRESHOLD, RABBIT_SIZE, nudgePlacement, releasePlacement, resolveRabbitPoint, snapEdgeAt,
  type Point, type RabbitEdge, type RabbitPlacement, type Size,
} from "./placement.js";

export interface RabbitDragState {
  /** Live top-left while dragging; null when at rest. */
  point: Point | null;
  /** Snap zone the bubble is in, for the zone highlight and "Release to snap right". */
  zone: RabbitEdge | null;
}

const ARROWS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

/**
 * Pointer drag with capture plus arrow-key moves. Events stop here, so a drag on the
 * rabbit never reaches canvas pan handlers. A press that travels under 4 px is a click.
 */
export function useRabbitDrag({ placement, viewport, onPlace, onActivate, size = RABBIT_SIZE }: {
  placement: RabbitPlacement; viewport: Size; onPlace(next: RabbitPlacement): void; onActivate(): void; size?: number;
}) {
  const [drag, setDrag] = useState<RabbitDragState>({ point: null, zone: null });
  const start = useRef<{ pointerId: number; x: number; y: number; origin: Point; moved: boolean } | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    const origin = resolveRabbitPoint(placement, viewport, size);
    start.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, origin, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const current = start.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    current.moved = true;
    const point = { left: current.origin.left + dx, top: current.origin.top + dy };
    setDrag({ point, zone: snapEdgeAt(point, viewport, size) });
  };
  const finish = (event: PointerEvent<HTMLElement>, commit: boolean) => {
    const current = start.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    start.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    setDrag({ point: null, zone: null });
    if (!current.moved) { if (commit) onActivate(); return; }
    if (commit) onPlace(releasePlacement({ left: current.origin.left + event.clientX - current.x, top: current.origin.top + event.clientY - current.y }, viewport, size));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (ARROWS.has(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      onPlace(nudgePlacement(placement, event.key as "ArrowLeft", event.shiftKey, viewport, size));
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onActivate();
    }
  };
  return {
    drag,
    handlers: {
      onPointerDown, onPointerMove,
      onPointerUp: (event: PointerEvent<HTMLElement>) => finish(event, true),
      onPointerCancel: (event: PointerEvent<HTMLElement>) => finish(event, false),
      onKeyDown,
      // Screen readers activate with a bare click (detail 0); pointer clicks were handled on release.
      onClick: (event: { detail: number }) => { if (event.detail === 0) onActivate(); },
      onWheel: (event: { stopPropagation(): void }) => event.stopPropagation(),
    },
  };
}
