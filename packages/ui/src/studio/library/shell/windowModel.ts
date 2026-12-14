export interface FocusWindow {
  place: string;
  edge: "top" | "left";
  closed: readonly string[];
}

const CLOSED_LIMIT = 500;
export const openFocus = (place: string, edge: FocusWindow["edge"] = "top"): FocusWindow => ({ place, edge, closed: [] });
export const setWindowTabs = (window: FocusWindow, edge: FocusWindow["edge"]): FocusWindow => ({ ...window, edge });
export const visibleSessions = (sessions: readonly string[], window: FocusWindow) => sessions.filter(id => !window.closed.includes(id));

export function closeSession(window: FocusWindow, id: string): FocusWindow {
  if (window.closed.includes(id)) return window;
  return { ...window, closed: [...window.closed, id].slice(-CLOSED_LIMIT) };
}

export function reopenSession(window: FocusWindow, id: string): FocusWindow {
  return { ...window, closed: window.closed.filter(item => item !== id) };
}
