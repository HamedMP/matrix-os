import type { AgentsMissionClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";

/** WS-4 sub-flag for swarm mission control (spec 2782 mission-control.md). */
export const MISSION_CONTROL_FLAG = "agents_mission_control";
export const MISSION_CONTROL_BUILTIN_PATH = "__mission-control__";
export const MISSION_CONTROL_TITLE = "Board";

type Resolver = () => AgentsMissionClient | null;
let resolver: Resolver | null = null;

/** Every call fails until a host binds its computer: the surface shows its error state, never invented rows. */
const UNAVAILABLE = new Proxy({} as AgentsMissionClient, {
  get: () => new Proxy({}, { get: () => () => Promise.reject(new Error("unavailable")) }),
}) satisfies AgentsMissionClient;

/**
 * Hosts bind the transport-backed client: Web Desktop/Canvas `createAgentsMissionClient(getShellMatrixClient())`,
 * Electron Desktop the signed-in computer's `matrixClientFor(api)`. Returns an undo.
 */
export function setMissionClientResolver(next: Resolver): () => void {
  resolver = next;
  return () => {
    if (resolver === next) resolver = null;
  };
}

/** Shared client for every host surface; tests pass `createMissionFixtureClient()` directly. */
export function missionClient(): AgentsMissionClient {
  return resolver?.() ?? UNAVAILABLE;
}

export function missionControlTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: MISSION_CONTROL_BUILTIN_PATH };
}
