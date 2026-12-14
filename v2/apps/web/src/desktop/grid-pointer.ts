import { useRef, useState, type PointerEvent } from "react";

import { pointFor, type Point } from "./icon-layout";
import type { DesktopItems } from "./item-actions";

type Gesture = {
  readonly pointer: number;
  readonly start: Point;
  readonly ids: readonly string[];
  readonly box: boolean;
  readonly additive: boolean;
  readonly original: readonly string[];
  readonly active: boolean;
};

const toggled = (ids: readonly string[], id: string) =>
  ids.includes(id) ? ids.filter((candidate) => candidate !== id) : [...ids, id];

export const useGridPointer = (model: DesktopItems) => {
  const gesture = useRef<Gesture | null>(null);
  const [motion, setMotion] = useState<{ gesture: Gesture; point: Point } | null>(null);
  const clicks = useRef(false);

  const point = (event: PointerEvent<HTMLDivElement>): Point => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: event.clientX - bounds.left + event.currentTarget.scrollLeft,
      y: event.clientY - bounds.top + event.currentTarget.scrollTop,
    };
  };

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || !(event.target instanceof Element)) return;
    if (event.target.closest("input,[data-desktop-panel]")) return;
    const item = event.target.closest<HTMLElement>("[data-desktop-item]")?.dataset.desktopItem;
    const box = event.target.closest("[data-desktop-background]") !== null;
    if (!item && !box) return;
    const additive = event.metaKey || event.ctrlKey;
    const original = model.selected;
    const next = item
      ? additive
        ? toggled(original, item)
        : original.includes(item)
          ? original
          : [item]
      : additive
        ? original
        : [];
    model.select(next);
    if (box) model.showPanel(null);
    clicks.current = false;
    gesture.current = {
      pointer: event.pointerId,
      start: point(event),
      ids: item && next.includes(item) ? [item, ...next.filter((id) => id !== item)] : next,
      box,
      additive,
      original,
      active: false,
    };
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    const at = point(event);
    if (!current.active && Math.hypot(at.x - current.start.x, at.y - current.start.y) < 5) return;
    if (!current.active) {
      event.currentTarget.setPointerCapture(current.pointer);
      gesture.current = { ...current, active: true };
    }
    clicks.current = true;
    setMotion({ gesture: current, point: at });
    if (!current.box) return;
    const box = boundsOf(current.start, at);
    const hits = model.placed
      .filter(({ cell }) => {
        const origin = pointFor(cell, model.grid);
        return (
          box.left < origin.x + model.grid.width - 8 &&
          box.left + box.width > origin.x &&
          box.top < origin.y + model.grid.height - 8 &&
          box.top + box.height > origin.y
        );
      })
      .map(({ id }) => id);
    model.select(current.additive ? [...new Set([...current.original, ...hits])] : hits);
  };

  const stop = (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    gesture.current = null;
    setMotion(null);
    if (cancelled && current.box) model.select(current.original);
    if (cancelled || current.box || !current.active) return;
    const at = point(event);
    model.move(current.ids, { x: at.x - current.start.x, y: at.y - current.start.y });
  };

  const drag =
    motion && !motion.gesture.box
      ? {
          ids: motion.gesture.ids,
          delta: { x: motion.point.x - motion.gesture.start.x, y: motion.point.y - motion.gesture.start.y },
        }
      : null;
  const box = motion?.gesture.box ? boundsOf(motion.gesture.start, motion.point) : null;

  return { down, move, stop, drag, box, didDrag: () => clicks.current };
};

const boundsOf = (start: Point, end: Point) => ({
  left: Math.min(start.x, end.x),
  top: Math.min(start.y, end.y),
  width: Math.abs(start.x - end.x),
  height: Math.abs(start.y - end.y),
});
