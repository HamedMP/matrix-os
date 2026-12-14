import { useState, useSyncExternalStore } from "react";
import { z } from "zod";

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

export const sidebarWidthLimits = { min: 200, max: 420, initial: 292 } as const;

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

const Section = z.enum(["computers", "projects", "spaces"]);
type SectionId = z.infer<typeof Section>;
const Layout = z.object({
  height: z.number().int().positive().nullable().default(null),
  closed: z.array(Section).max(3).default([]),
});
type Layout = z.infer<typeof Layout>;

const layoutKey = "mos.sidebar.layout";
const readLayout = (): Layout => {
  try {
    const saved = Layout.safeParse(JSON.parse(window.localStorage.getItem(layoutKey) ?? "{}"));
    if (saved.success) return saved.data;
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error;
  }
  return Layout.parse({});
};

export const useSidebarLayout = () => {
  const [layout, setLayout] = useState(readLayout);
  const update = (patch: Partial<Layout>) => {
    const next = { ...layout, ...patch };
    setLayout(next);
    try {
      window.localStorage.setItem(layoutKey, JSON.stringify(next));
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      console.warn("Could not save the sidebar layout.");
    }
  };
  const isOpen = (id: SectionId) => !layout.closed.includes(id);
  return {
    height: layout.height,
    setHeight: (height: number | null) => update({ height }),
    isOpen,
    toggle: (id: SectionId) =>
      update({ closed: isOpen(id) ? [...layout.closed, id] : layout.closed.filter((entry) => entry !== id) }),
  };
};
