import { useMemo, useSyncExternalStore } from "react";
import type { SharedAgentsInbox } from "../../agents/shared-inbox.js";
import type { ComputerInboxState } from "../../agents/inbox-model.js";
import type { SidebarAgentSource } from "../model/sidebar-forest.js";
import { sidebarAgentsFromNodes } from "../model/sidebar-sources.js";

const EMPTY: readonly ComputerInboxState[] = [];
const emptySnapshot = () => EMPTY;
const noSubscribe = () => () => undefined;

/**
 * Sidebar option A slice 2: WS-4's per-computer Agents inventory (the surface's shared inbox store, which already
 * reads `/api/agents/nodes` and streams node changes) as sidebar agent sources. No new reads. `computerIdFor` maps a
 * runtime slot to the sidebar computer id (null: not listed); pass a stable callback. `shared` null turns it off.
 */
export function useSidebarAgents(shared: SharedAgentsInbox | null, computerIdFor: (runtimeSlot: string) => string | null): SidebarAgentSource[] {
  const store = shared ? shared.store() : null;
  const states = useSyncExternalStore(store ? store.subscribe : noSubscribe, store ? store.getSnapshot : emptySnapshot, emptySnapshot);
  return useMemo(() => states.flatMap((state) => {
    const computerId = state.nodesStatus === "ready" ? computerIdFor(state.computerId) : null;
    return computerId ? sidebarAgentsFromNodes(computerId, state.computerId, Object.values(state.nodes), Date.now()) : [];
  }), [states, computerIdFor]);
}
