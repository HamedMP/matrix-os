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
