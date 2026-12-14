import { useSyncExternalStore } from "react";

const storageKey = "mos.sidebar.collapsed";
const listeners = new Set<() => void>();
let collapsed = window.localStorage.getItem(storageKey) === "true";

const publish = () => {
  window.localStorage.setItem(storageKey, String(collapsed));
  window.matrixDesktop?.setSidebarCollapsed(collapsed);
  for (const listener of listeners) listener();
};

export const syncSidebarWithWindow = () => window.matrixDesktop?.setSidebarCollapsed(collapsed);

export const toggleSidebar = () => {
  collapsed = !collapsed;
  publish();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useSidebarCollapsed = () => useSyncExternalStore(subscribe, () => collapsed);

export const sidebarWidthLimits = { min: 200, max: 420, initial: 260 } as const;

const widthKey = "mos.sidebar.width";
const widthListeners = new Set<() => void>();
const clampWidth = (value: number) =>
  Math.round(Math.min(sidebarWidthLimits.max, Math.max(sidebarWidthLimits.min, value)));
const storedWidth = Number(window.localStorage.getItem(widthKey));
let width = Number.isFinite(storedWidth) && storedWidth > 0 ? clampWidth(storedWidth) : sidebarWidthLimits.initial;

export const setSidebarWidth = (next: number) => {
  width = clampWidth(next);
  window.localStorage.setItem(widthKey, String(width));
  for (const listener of widthListeners) listener();
};

const subscribeWidth = (listener: () => void) => {
  widthListeners.add(listener);
  return () => widthListeners.delete(listener);
};

export const useSidebarWidth = () => useSyncExternalStore(subscribeWidth, () => width);
export { clampWidth as clampSidebarWidth };
