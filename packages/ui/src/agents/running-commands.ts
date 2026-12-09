import { registerStudioCommand, studioCommands } from "../studio/registry/registries.js";
import type { AgentsInboxStore, RunningCommand } from "./inbox-store.js";

const titles: Record<RunningCommand, string> = {
  "space-tree": "Space tree",
  "swarm-list": "Swarm list",
  "send-to-several": "Send to several",
};

/** Queue the view before opening the registered Agents page, including on its first mount. */
export function registerRunningCommands(store: () => AgentsInboxStore, openAgents: () => void) {
  for (const command of Object.keys(titles) as RunningCommand[]) {
    const id = `agents.${command}`;
    if (studioCommands.get(id)) continue;
    registerStudioCommand({ id, title: titles[command], group: "Agents", flag: "studio_v2_agents",
      run: () => { store().runningCommand?.select(command); openAgents(); } });
  }
}
