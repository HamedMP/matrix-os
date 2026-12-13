import { useCallback, useSyncExternalStore } from "react";

/**
 * Studio's sidebar hosts Files' places while the Files page is open (Hamed 2026-12-13): one sidebar, not Studio's
 * computers and agents next to Files' own. Studio mounts `FilesSidebarSlot` as the Files rail's sidebar pane;
 * `FilesExplorer` portals its sidebar there and drops its inline one. Only one slot exists at a time.
 */
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

function setSlot(element: HTMLElement | null): void {
  if (slot === element) return;
  slot = element;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useFilesSidebarSlot(): HTMLElement | null {
  return useSyncExternalStore(subscribe, () => slot, () => null);
}

export function FilesSidebarSlot() {
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (element) setSlot(element);
    else setSlot(null);
  }, []);
  return <div ref={ref} className="st-files-sidebar-slot" data-files-sidebar-slot="" />;
}
