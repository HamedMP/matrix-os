import type { ComputeNodesClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { createComputeNodesFixtureClient } from "./fixture-client.js";

/** Spec 2798 compute nodes flag (WS-3 frames 87.1-87.4). */
export const COMPUTE_NODES_FLAG = "studio_v2_compute_nodes";
export const ADD_COMPUTER_BUILTIN_PATH = "__add-computer__";
export const ADD_COMPUTER_TITLE = "Add a computer";

let defaultClient: ComputeNodesClient | null = null;

// swarm-stub: replace with `client.computeNodes.*` when the platform compute-node routes land.
export function computeNodesClient(): ComputeNodesClient {
  defaultClient ??= createComputeNodesFixtureClient({ latencyMs: 120 });
  return defaultClient;
}

export function addComputerTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: ADD_COMPUTER_BUILTIN_PATH };
}
