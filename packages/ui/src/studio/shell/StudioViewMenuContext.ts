import { createContext, useEffect, useSyncExternalStore } from "react";

/** The current renderer's entry into Studio. A null value keeps the legacy view menu. */
export const StudioViewMenuContext = createContext<(() => void) | null>(null);

// The view menu can render outside the view host's tree (Electron's NavigationHeader is a sibling of
// DesktopViewHost), so the host also publishes its Studio entry renderer-wide. Last publisher wins.
const publishers: Array<() => void> = [];
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function current(): (() => void) | null {
  return publishers.at(-1) ?? null;
}

/** A view host publishes its Studio entry while Studio is available; null publishes nothing. */
export function usePublishStudioViewMenu(open: (() => void) | null): void {
  useEffect(() => {
    if (!open) return;
    publishers.push(open);
    notify();
    return () => {
      const index = publishers.lastIndexOf(open);
      if (index >= 0) publishers.splice(index, 1);
      notify();
    };
  }, [open]);
}

/** The published Studio entry, for view menus mounted outside a view host's tree. */
export function usePublishedStudioViewMenu(): (() => void) | null {
  return useSyncExternalStore(subscribe, current, () => null);
}
