import type { AgentsMissionClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { createMissionFixtureClient } from "./fixture-client.js";

/** WS-4 sub-flag for swarm mission control (spec 2782 mission-control.md). */
export const MISSION_CONTROL_FLAG = "agents_mission_control";
export const MISSION_CONTROL_BUILTIN_PATH = "__mission-control__";
export const MISSION_CONTROL_TITLE = "Board";

let defaultClient: AgentsMissionClient | null = null;

/** Shared client for every host surface; the in-memory fixture until the `agents.*` mission routes land. */
// swarm-stub: replace with the transport-backed AgentsMissionClient (packages/client/src/agents) when WS-4 ships the routes.
export function missionClient(): AgentsMissionClient {
  defaultClient ??= createMissionFixtureClient({ latencyMs: 120 });
  return defaultClient;
}

export function missionControlTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: MISSION_CONTROL_BUILTIN_PATH };
}
