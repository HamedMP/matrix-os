import type { CSSProperties } from "react";

type Point = { readonly x: number; readonly y: number; readonly at: number };

const freshMs = 1500;
let lastPointer: Point | null = null;

if (typeof window !== "undefined") {
  window.addEventListener(
    "pointerdown",
    (event) => {
      lastPointer = { x: event.clientX, y: event.clientY, at: performance.now() };
    },
    true,
  );
}

const focusedCenter = () => {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement) || element === document.body) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
};

export const interactionPoint = () => {
  if (lastPointer && performance.now() - lastPointer.at < freshMs) return lastPointer;
  return focusedCenter();
};

export type OriginStyle = CSSProperties & { readonly "--origin-dx"?: string; readonly "--origin-dy"?: string };

export const centeredOriginStyle = (): OriginStyle => {
  const point = interactionPoint();
  if (!point) return {};
  return {
    "--origin-dx": `${Math.round(point.x - window.innerWidth / 2)}px`,
    "--origin-dy": `${Math.round(point.y - window.innerHeight / 2)}px`,
  };
};
