import { useSyncExternalStore } from "react";
import type { AgentsMissionClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";

/** WS-4 sub-flag for swarm mission control (spec 2782 mission-control.md). */
export const MISSION_CONTROL_FLAG = "agents_mission_control";
export const MISSION_CONTROL_BUILTIN_PATH = "__mission-control__";
export const MISSION_CONTROL_TITLE = "Board";

/** The client for one computer of the tab, or null when that computer isn't connected. Must return a stable object per connection. */
export type MissionClientResolver = (computerId: string) => AgentsMissionClient | null;
/** Notifies when the host's connection changes (sign-in, reconnect, computer switch). */
export type MissionClientSubscribe = (onChange: () => void) => () => void;

let resolver: MissionClientResolver | null = null;
let unhost: (() => void) | null = null;
const listeners = new Set<() => void>();
const MAX_LISTENERS = 256;

function notify() {
  for (const listener of listeners) listener();
}

/** Every call fails until a host binds its computer: the surface shows its error state, never invented rows. */
const UNAVAILABLE = new Proxy({} as AgentsMissionClient, {
  get: () => new Proxy({}, { get: () => () => Promise.reject(new Error("unavailable")) }),
}) satisfies AgentsMissionClient;

/**
 * Hosts bind the transport-backed client: Web Desktop/Canvas `createAgentsMissionClient(getShellMatrixClient())`,
 * Electron Desktop the signed-in computer's `matrixClientFor(api)` with `useConnection.subscribe`. Returns an undo.
 */
export function setMissionClientResolver(next: MissionClientResolver, subscribe?: MissionClientSubscribe): () => void {
  unhost?.();
  resolver = next;
  // One host subscription fans out to every mounted surface.
  unhost = subscribe ? subscribe(notify) : null;
  notify();
  return () => {
    if (resolver !== next) return;
    unhost?.();
    unhost = null;
    resolver = null;
    notify();
  };
}

/** Shared client for one computer (the local one by default); tests pass `createMissionFixtureClient()` directly. */
export function missionClient(computerId: string = STUDIO_LOCAL_COMPUTER_ID): AgentsMissionClient {
  return resolver?.(computerId) ?? UNAVAILABLE;
}

function subscribe(onChange: () => void): () => void {
  if (listeners.size < MAX_LISTENERS) listeners.add(onChange);
  else console.warn("[mission-control] too many surfaces listening for the host connection; this one won't re-resolve");
  return () => {
    listeners.delete(onChange);
  };
}

/** The client for a tab's computer, re-resolved when the host binds, reconnects or switches computers. */
export function useMissionClient(computerId: string = STUDIO_LOCAL_COMPUTER_ID): AgentsMissionClient {
  return useSyncExternalStore(subscribe, () => missionClient(computerId), () => UNAVAILABLE);
}

export function missionControlTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: MISSION_CONTROL_BUILTIN_PATH };
}
