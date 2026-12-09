import { useSyncExternalStore } from "react";
import { isNeedsYou } from "@matrix-os/contracts/agents-orchestration";
import { createAgentsInboxStore, type AgentsInboxComputer, type AgentsInboxStore, type InboxAnalytics } from "./inbox-store.js";

/**
 * One inbox store per surface, shared by the rail badge, the Agents page and the
 * toast host, so they read one stream and can never disagree. Started on first use.
 */
export interface SharedAgentsInbox {
  store(): AgentsInboxStore;
  /** Rebuild for a new computer set (Electron runtime switch); stops the old store. */
  reset(computers: () => readonly AgentsInboxComputer[]): void;
}

export function createSharedAgentsInbox(computers: () => readonly AgentsInboxComputer[], options: { analytics?: InboxAnalytics } = {}): SharedAgentsInbox {
  let factory = computers;
  let current: AgentsInboxStore | null = null;
  return {
    store() {
      if (!current) {
        current = createAgentsInboxStore({ computers: factory(), ...(options.analytics ? { analytics: options.analytics } : {}) });
        current.start();
      }
      return current;
    },
    reset(next) {
      factory = next;
      current?.stop();
      current = null;
    },
  };
}

const EMPTY: readonly never[] = [];

/** Needs-you count across every computer: the Agents rail dot (INB-12). */
export function useAgentsNeedsYou(shared: SharedAgentsInbox): number {
  const store = shared.store();
  const computers = useSyncExternalStore(store.subscribe, store.getSnapshot, () => EMPTY);
  let count = 0;
  for (const computer of computers) for (const item of Object.values(computer.items)) if (isNeedsYou(item.kind)) count += 1;
  return count;
}
