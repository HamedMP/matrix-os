import { approveShortcutAria } from "../chat/chat-approval-dock.js";
import { AgentsSwarm } from "../studio/icon-map.js";
import { NEW_AGENT_SESSION_SHORTCUT, type HostShortcut } from "../studio/model/shortcuts.js";
import { createActions, registerCreateAction, registerStudioCommand, studioCommands } from "../studio/registry/registries.js";
import type { AgentsInboxStore, RunningCommand } from "./inbox-store.js";

const activityCommandId = "agents.activity";

/** This key acts on the focused approval in an Activity detail or Chat. */
export function approvalShortcutHint(): HostShortcut {
  return { id: "agents.approve-once", title: "Approve", group: "Attention", shortcut: approveShortcutAria(), after: activityCommandId };
}

const titles: Record<RunningCommand, string> = {
  "space-tree": "Space tree",
  "swarm-list": "Swarm list",
  "send-to-several": "Send to several",
};

/** Queue the view before opening the registered Agents page, including on its first mount. */
export function registerRunningCommands(store: () => AgentsInboxStore, openAgents: () => void) {
  const flag = "studio_v2_agents";
  const title = "New agent session";
  const shortcut = NEW_AGENT_SESSION_SHORTCUT;
  const start = () => { store().runningCommand?.select("new-task"); openAgents(); };
  if (!createActions.get("new-agent-session")) {
    registerCreateAction({ id: "new-agent-session", label: title, icon: AgentsSwarm, group: "start", flag, shortcut, run: start });
  }
  if (!studioCommands.get("agents.new-session")) {
    registerStudioCommand({ id: "agents.new-session", title, group: "Agents", flag, shortcut, run: start });
  }
  if (!studioCommands.get(activityCommandId)) {
    registerStudioCommand({ id: activityCommandId, title: "Activity", group: "Attention", flag, shortcut: "Mod+Shift+I",
      run: () => { store().runningCommand?.select("activity"); openAgents(); } });
  }
  for (const command of Object.keys(titles) as RunningCommand[]) {
    const id = `agents.${command}`;
    if (studioCommands.get(id)) continue;
    registerStudioCommand({ id, title: titles[command], group: "Agents", flag,
      run: () => { store().runningCommand?.select(command); openAgents(); } });
  }
}
