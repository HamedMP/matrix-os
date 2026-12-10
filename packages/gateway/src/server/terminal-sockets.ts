/** Register every terminal socket: Matrix tabs, the terminal event stream, App OS streams, and Herdr sessions (spec 2701). */
import { MAX_APP_OS_CLIENT_FRAME_BYTES } from "@matrix-os/contracts/app-os";
import type { TeamTerminalService } from "../collaboration/team-terminal-service.js";
import type { HerdrAdapter } from "../herdr/adapter.js";
import { registerHerdrSessionRoutes } from "../herdr/register.js";
import { registerTerminalEventWebSocket } from "../terminal-agent/events-ws.js";
import type { TerminalAgentServices } from "../terminal-agent/services.js";
import { withMaxPayload } from "../websocket-payload.js";
import type { AppOsHandle } from "./app-os-routes.js";
import { registerTerminalWebSocketRoutes } from "./terminal-ws-routes.js";

type TerminalTabSocketOptions = Parameters<typeof registerTerminalWebSocketRoutes>[0];

export function registerTerminalSockets(options: Omit<TerminalTabSocketOptions, "terminalInputActivity" | "teamTerminals"> & {
  terminalAgents: TerminalAgentServices;
  herdrSessions: HerdrAdapter | null;
  appOs: Pick<AppOsHandle, "registerStreams">;
  /** The server behind `upgradeWebSocket`, so App OS streams can have their own message limit. */
  nodeWebSocket: Parameters<typeof withMaxPayload>[0];
  teamTerminals?(): Pick<TeamTerminalService, "noteOwnerInput" | "onOwnerEntries"> | undefined;
}) {
  const { app, upgradeWebSocket, getPrincipal, terminalRuntimeOwnerIds, terminalLiveOwnership, terminalAgents } = options;
  const terminal = registerTerminalWebSocketRoutes({ ...options, terminalInputActivity: terminalAgents.inputActivity });
  registerTerminalEventWebSocket({ app, upgradeWebSocket, hub: terminalAgents.events, getPrincipal,
    terminalOwnerIds: terminalRuntimeOwnerIds, teamTerminals: options.teamTerminals });
  options.appOs.registerStreams({ upgradeWebSocket: withMaxPayload(options.nodeWebSocket, MAX_APP_OS_CLIENT_FRAME_BYTES), terminal, terminalEvents: terminalAgents.events });
  return registerHerdrSessionRoutes({
    app, upgradeWebSocket, adapter: options.herdrSessions, getPrincipal, terminalOwnerIds: terminalRuntimeOwnerIds,
    terminalLiveOwnership, terminalInputActivity: terminalAgents.inputActivity,
  });
}
