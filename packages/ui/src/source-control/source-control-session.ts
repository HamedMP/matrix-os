import { useSyncExternalStore } from "react";
import type { SourceControlPort } from "./source-control-port.js";
import type { SourceControlView } from "./use-source-control.js";

/** What the 3h.1 sidebar needs from the diff page that owns the Source control state. */
export interface SourceControlSidebarState {
  view: SourceControlView;
  port: SourceControlPort;
  activePath: string | null;
  onSelect(path: string): void;
}

export interface SourceControlSidebarSession extends SourceControlSidebarState {
  computerId: string;
}

/**
 * Figma 3h.1: while a Source control diff tab is the active page, the right panel's Source control tab shows that
 * tab's sidebar. The active diff tab publishes its state here; the panel reads it. One slot: only the active page.
 */
let current: { owner: string; session: SourceControlSidebarSession } | null = null;
const MAX_LISTENERS = 64;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/** The active diff tab (`owner`) publishes its sidebar state, or withdraws it with null. Another owner's slot is kept. */
export function publishSourceControlSidebar(owner: string, session: SourceControlSidebarSession | null): void {
  if (session) {
    current = { owner, session };
    notify();
  } else if (current?.owner === owner) {
    current = null;
    notify();
  }
}

function subscribe(listener: () => void): () => void {
  if (listeners.size >= MAX_LISTENERS) {
    const oldest = listeners.values().next().value;
    if (oldest) listeners.delete(oldest);
    console.warn("[source-control] sidebar subscribers past the cap; dropped the oldest");
  }
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const snapshot = () => current;

/** The active diff tab's sidebar on this computer, or null (the panel then shows 83.7). */
export function useSourceControlSidebar(computerId: string): SourceControlSidebarSession | null {
  const slot = useSyncExternalStore(subscribe, snapshot, () => null);
  return slot && slot.session.computerId === computerId ? slot.session : null;
}

/** Tests only. */
export function resetSourceControlSidebarForTests(): void {
  current = null;
  listeners.clear();
}
