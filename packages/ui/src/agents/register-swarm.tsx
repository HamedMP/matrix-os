import { Activity } from "lucide-react";
import { registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import type { InboxOpenHandler } from "./inbox-actions.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { useCallback, useState } from "react";
import { NewTaskDialog } from "./NewTaskDialog.js";
import { connectionDetail, SwarmOverview } from "./SwarmOverview.js";
import { useAgentsInbox } from "./use-agents-inbox.js";

export const SWARM_TAB_PATH = "__swarm__";

/**
 * Figma 5.2: Swarm is its own Studio tab beside terminals and chats (with the sidebar), plus ⌘K "Open Swarm".
 * Each host passes its shared Agents store and how it opens an agent's terminal. Idempotent (HMR).
 */
export function registerSwarmStudio(host: StudioHost, options: { store(): AgentsInboxStore; onOpen: InboxOpenHandler; flag: string; computerId: string }): void {
  function SwarmTab() {
    return <SwarmPage store={options.store()} onOpen={options.onOpen} />;
  }
  const open = () => host.openTab({ kind: "builtin", computerId: options.computerId, path: SWARM_TAB_PATH }, { title: "Swarm", focus: true });
  if (!tabSurfaces.get(`builtin:${SWARM_TAB_PATH}`)) {
    registerTabSurface({ id: `builtin:${SWARM_TAB_PATH}`, kind: "builtin", path: SWARM_TAB_PATH, title: "Swarm", icon: Activity, flag: options.flag, component: SwarmTab });
  }
  if (!studioCommands.get("agents.swarm.open")) {
    registerStudioCommand({ id: "agents.swarm.open", title: "Open Swarm", group: "Agents", icon: Activity, flag: options.flag,
      keywords: ["swarm", "all agents", "every computer", "overview"], run: open });
  }
}

/** The Swarm tab: the overview plus New task (Figma 5.2 header), which starts an agent like Agents › New agent. */
function SwarmPage({ store, onOpen }: { store: AgentsInboxStore; onOpen: InboxOpenHandler }) {
  const computers = useAgentsInbox(store);
  const [tasking, setTasking] = useState(false);
  const launchable = computers.find((computer) => store.clientFor(computer.computerId));
  const loadProjects = useCallback(async (computerId: string, signal: AbortSignal) =>
    [...new Set([...(await store.workspaceProjects(computerId, signal)).values()].filter((id): id is string => id !== null))].sort(), [store]);
  return <div className="h-full min-h-0 overflow-y-auto">
    <SwarmOverview store={store} onOpen={onOpen} onNewTask={launchable ? () => setTasking(true) : undefined} />
    {launchable ? <NewTaskDialog open={tasking} onClose={() => setTasking(false)} initialComputerId={launchable.computerId}
      computers={computers.map((computer) => ({ computerId: computer.computerId, name: computer.name, client: store.clientFor(computer.computerId),
        connection: connectionDetail(computer),
        running: computer.nodesStatus === "ready" ? Object.values(computer.nodes).filter((node) => node.state === "live" || node.state === "starting").length : null }))}
      loadProjects={loadProjects}
      onStarted={(node, computerId) => { if (node.focus) onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId }); }} /> : null}
  </div>;
}
