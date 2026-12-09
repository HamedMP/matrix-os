import { Activity } from "lucide-react";
import { registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import type { InboxOpenHandler } from "./inbox-actions.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { SwarmOverview } from "./SwarmOverview.js";

export const SWARM_TAB_PATH = "__swarm__";

/**
 * Figma 5.2: Swarm is its own Studio tab beside terminals and chats (with the sidebar), plus ⌘K "Open Swarm".
 * Each host passes its shared Agents store and how it opens an agent's terminal. Idempotent (HMR).
 */
export function registerSwarmStudio(host: StudioHost, options: { store(): AgentsInboxStore; onOpen: InboxOpenHandler; flag: string; computerId: string }): void {
  function SwarmTab() {
    return <div className="h-full min-h-0 overflow-y-auto"><SwarmOverview store={options.store()} onOpen={options.onOpen} /></div>;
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
