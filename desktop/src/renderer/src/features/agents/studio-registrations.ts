import {
  STUDIO_RAIL_ICONS, studioHost, railItems, useAgentsSourceGeneration, registerRailItem, registerRightPanelTab, registerStudioCommand, registerTabSurface, rightPanelTabs, studioCommands, tabSurfaces,
  type StudioHost,
} from "@matrix-os/ui/studio";
import { queueFolderAgentTask, useFolderAgentTaskReady, type FolderAgentTaskTarget, TestsCiIcon, registerAgentStatusSegments, registerRunningCommands, registerSwarmStudio, useAgentsNeedsYou } from "@matrix-os/ui/agents";
import TestsCiPanel from "./TestsCiPanel";
import AgentsTab, { openAgentsTarget } from "./AgentsTab";
import { desktopAgentsInbox, desktopAgentsSource } from "./shared";
import { desktopRegistryFlagLookup, useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import { useConnection } from "../../stores/connection";

const FLAG = "studio_v2_agents";
const THIS_COMPUTER = "computer:primary";

function openAgentsTab(host: StudioHost): void {
  host.openTab({ kind: "builtin", computerId: THIS_COMPUTER, path: "__agents__" }, { title: "Agents", focus: true });
}

export function useDesktopFolderAgentTaskReady(runtimeSlot: string | null): boolean {
  const enabled = useDesktopFlagLookup()(FLAG);
  const signedIn = useConnection(state => state.status === "signed-in" && Boolean(state.api));
  return useFolderAgentTaskReady(desktopAgentsInbox, desktopAgentsSource, runtimeSlot, enabled && signedIn);
}

export function openDesktopFolderAgentTask(target: FolderAgentTaskTarget): boolean {
  if (!desktopRegistryFlagLookup().isFlagOn(FLAG)) return false;
  const connection = useConnection.getState();
  if (connection.status !== "signed-in" || !connection.api) return false;
  return queueFolderAgentTask(desktopAgentsInbox.store(), target, () => openAgentsTab(studioHost.host));
}

/** WS-4 Studio entries for Electron Desktop: Agents rail item with the needs-you dot, `__agents__` tab, ⌘K. Idempotent (HMR). */
export function registerAgentsStudio(host: StudioHost): void {
  const openAgents = () => openAgentsTab(host);
  registerRunningCommands(desktopAgentsInbox.store, openAgents);
  registerAgentStatusSegments(desktopAgentsInbox, desktopAgentsSource, openAgents);
  // Figma 5.2: Swarm as its own Studio tab, beside terminals and chats.
  registerSwarmStudio(host, { store: desktopAgentsInbox.store, onOpen: openAgentsTarget, flag: FLAG, computerId: THIS_COMPUTER });
  if (!railItems.get("agents")) {
    registerRailItem({ id: "agents", label: "Agents", icon: STUDIO_RAIL_ICONS.agents, flag: FLAG, onSelect: openAgents, useBadge: () => { useAgentsSourceGeneration(desktopAgentsSource); return useAgentsNeedsYou(desktopAgentsInbox); } });
  }
  if (!tabSurfaces.get("builtin:__agents__")) {
    registerTabSurface({ id: "builtin:__agents__", kind: "builtin", path: "__agents__", title: "Agents", icon: STUDIO_RAIL_ICONS.agents, railId: "agents", page: true, flag: FLAG, component: AgentsTab });
  }
  // 83.8: after Files and Changes in the right panel.
  if (!rightPanelTabs.get("tests-ci")) {
    registerRightPanelTab({ id: "tests-ci", label: "Tests & CI", icon: TestsCiIcon, flag: FLAG, order: 300, component: TestsCiPanel });
  }
  if (!studioCommands.get("agents.open")) {
    registerStudioCommand({ id: "agents.open", title: "Open Agents", group: "Agents", flag: FLAG, keywords: ["agents", "inbox", "activity", "needs you"], run: openAgents });
  }
}
