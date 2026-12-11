import {
  STUDIO_RAIL_ICONS, studioHost, railItems, useAgentsSourceGeneration, registerRailItem, registerRightPanelTab, registerStudioCommand, registerTabSurface, rightPanelTabs, studioCommands, tabSurfaces,
  type StudioHost,
} from "@matrix-os/ui/studio";
import { queueFolderAgentTask, useFolderAgentTaskReady, type FolderAgentTaskTarget, TestsCiIcon, registerAgentStatusSegments, registerRunningCommands, registerSwarmStudio, useAgentsNeedsYou } from "@matrix-os/ui/agents";
import { TestsCiPanel } from "./TestsCiPanel";
import { AgentsWindow, openAgentsTarget } from "./AgentsWindow";
import { webAgentsInbox, webAgentsSource } from "./shared";
import { shellRegistryFlagLookup, useShellFlagLookup } from "@/components/studio/use-shell-studio-flags";

const FLAG = "studio_v2_agents";
/** The gateway this page talks to; WS-3's computers store names it once it lands. */
const THIS_COMPUTER = "computer:primary";

function openAgentsTab(host: StudioHost): void {
  host.openTab({ kind: "builtin", computerId: THIS_COMPUTER, path: "__agents__" }, { title: "Agents", focus: true });
}

export function useWebFolderAgentTaskReady(runtimeSlot: string | null): boolean {
  const enabled = useShellFlagLookup()(FLAG);
  return useFolderAgentTaskReady(webAgentsInbox, webAgentsSource, runtimeSlot, enabled);
}

export function openWebFolderAgentTask(target: FolderAgentTaskTarget): boolean {
  if (!shellRegistryFlagLookup().isFlagOn(FLAG)) return false;
  return queueFolderAgentTask(webAgentsInbox.store(), target, () => openAgentsTab(studioHost.host));
}

/** WS-4 Studio entries for Web Desktop / Web Canvas: Agents rail item with the needs-you dot, `__agents__` tab, ⌘K. Idempotent (HMR). */
export function registerAgentsStudio(host: StudioHost): void {
  const openAgents = () => openAgentsTab(host);
  registerRunningCommands(webAgentsInbox.store, openAgents);
  registerAgentStatusSegments(webAgentsInbox, webAgentsSource, openAgents);
  // Figma 5.2: Swarm as its own Studio tab, beside terminals and chats.
  registerSwarmStudio(host, { store: webAgentsInbox.store, onOpen: openAgentsTarget, flag: FLAG, computerId: THIS_COMPUTER });
  if (!railItems.get("agents")) {
    registerRailItem({ id: "agents", label: "Agents", icon: STUDIO_RAIL_ICONS.agents, flag: FLAG, onSelect: openAgents, useBadge: () => { useAgentsSourceGeneration(webAgentsSource); return useAgentsNeedsYou(webAgentsInbox); } });
  }
  if (!tabSurfaces.get("builtin:__agents__")) {
    registerTabSurface({ id: "builtin:__agents__", kind: "builtin", path: "__agents__", title: "Agents", icon: STUDIO_RAIL_ICONS.agents, railId: "agents", page: true, flag: FLAG, component: AgentsWindow });
  }
  // 83.8: after Files and Changes in the right panel.
  if (!rightPanelTabs.get("tests-ci")) {
    registerRightPanelTab({ id: "tests-ci", label: "Tests & CI", icon: TestsCiIcon, flag: FLAG, order: 300, component: TestsCiPanel });
  }
  if (!studioCommands.get("agents.open")) {
    registerStudioCommand({ id: "agents.open", title: "Open Agents", group: "Agents", flag: FLAG, keywords: ["agents", "inbox", "activity", "needs you"], run: openAgents });
  }
}
