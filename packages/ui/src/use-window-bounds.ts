import { useLayoutEffect, useState } from "react";

/** App windows in Electron Desktop, Web Desktop and Web Canvas. */
export const APP_WINDOW_SELECTOR = "[data-os-window], [data-window-id], [data-canvas-window]";
const MIN_WIDTH = 320;
const MIN_HEIGHT = 200;

export interface AlertWindowBounds { left: number; top: number; width: number; height: number; borderRadius: string }

/** Visible part of the app window around `anchor`; null means use the whole viewport. */
export function windowBoundsOf(anchor: Element | null): AlertWindowBounds | null {
  const owner = anchor?.closest(APP_WINDOW_SELECTOR);
  if (!owner) return null;
  const rect = owner.getBoundingClientRect();
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const width = Math.min(window.innerWidth, rect.right) - left;
  const height = Math.min(window.innerHeight, rect.bottom) - top;
  // A tiny or mostly off-screen window cannot hold a readable dialog.
  if (width < MIN_WIDTH || height < MIN_HEIGHT) return null;
  return { left, top, width, height, borderRadius: getComputedStyle(owner).borderRadius };
}

/** Keeps an open alert dialog over the window that asked the question. */
export function useWindowBounds(anchor: Element | null, active: boolean): AlertWindowBounds | null {
  const [bounds, setBounds] = useState<AlertWindowBounds | null>(null);
  useLayoutEffect(() => {
    if (!active) { setBounds(null); return; }
    const measure = () => setBounds(windowBoundsOf(anchor));
    measure();
    const owner = anchor?.closest(APP_WINDOW_SELECTOR);
    const observer = typeof ResizeObserver === "undefined" || !owner ? null : new ResizeObserver(measure);
    if (owner) observer?.observe(owner);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [anchor, active]);
  return bounds;
}
