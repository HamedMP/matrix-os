import { MatrixClientError, type ComputeNodesClient, type GatewayNamespaces } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { createComputeNodesFixtureClient } from "./fixture-client.js";
import { computeNodesClientFromPlatform, type ComputePlatformTransport } from "./platform-client.js";

/** Spec 2798 compute nodes flag (frames 87.1-87.4). */
export const COMPUTE_NODES_FLAG = "studio_v2_compute_nodes";
export const ADD_COMPUTER_BUILTIN_PATH = "__add-computer__";
export const ADD_COMPUTER_TITLE = "Add a computer";

/** `client.computeNodes` (or `client.computer(slot).computeNodes`) from `@matrix-os/client`. */
export type ComputeNodesNamespace = GatewayNamespaces["computeNodes"];

/** Adapts the generated `computeNodes.*` operations to the section's client shape. */
export function computeNodesClientFrom(ns: ComputeNodesNamespace): ComputeNodesClient {
  return {
    installCommand: (input, options) => ns.installCommand(input, options),
    enrollments: {
      lookup: (input, options) => ns.enrollments.lookup(input, options),
      decide: (input, options) => ns.enrollments.decide(input, options),
    },
    readiness: (input, options) => ns.readiness(input, options),
    list: async (options) => (await ns.list({}, options)).items,
    update: (input, options) => ns.update(input, options),
    remove: async (input, options) => { await ns.remove(input, options); },
  };
}

const unavailable = () => Promise.reject(new MatrixClientError("unavailable"));
/** While the host has no connection yet: every call fails as unavailable (never fixture data). */
const DISCONNECTED: ComputeNodesClient = {
  installCommand: unavailable, enrollments: { lookup: unavailable, decide: unavailable }, readiness: unavailable, list: unavailable, update: unavailable, remove: unavailable,
};

let source: (() => ComputeNodesNamespace | null) | null = null;
let cached: { ns: ComputeNodesNamespace; client: ComputeNodesClient } | null = null;
let fixture: ComputeNodesClient | null = null;
let platformSource: (() => ComputePlatformTransport | null) | null = null;
let platformCached: { transport: ComputePlatformTransport; client: ComputeNodesClient } | null = null;

/**
 * The host's way to the platform's owner routes (spec 2798): the one owner-bound enrollment and node
 * that matrix-node pairs with. When bound it wins over the gateway namespace.
 */
export function bindComputeNodesPlatform(next: (() => ComputePlatformTransport | null) | null): void {
  platformSource = next;
  platformCached = null;
}

/**
 * The host binds its gateway client once at registration (Web: same-origin session; Electron: the
 * connected computer). The namespace is read on each call, so a reconnect is picked up.
 */
export function bindComputeNodesClient(next: (() => ComputeNodesNamespace | null) | null): void {
  source = next;
  cached = null;
}

/** The bound gateway client, stable while its connection is; the fixture only when no host bound one (tests, gallery). */
export function computeNodesClient(): ComputeNodesClient {
  if (platformSource) {
    const transport = platformSource();
    if (!transport) return DISCONNECTED;
    if (platformCached?.transport !== transport) platformCached = { transport, client: computeNodesClientFromPlatform(transport) };
    return platformCached.client;
  }
  if (!source) return (fixture ??= createComputeNodesFixtureClient({ latencyMs: 120 }));
  const ns = source();
  if (!ns) return DISCONNECTED;
  if (cached?.ns !== ns) cached = { ns, client: computeNodesClientFrom(ns) };
  return cached.client;
}

export function addComputerTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: ADD_COMPUTER_BUILTIN_PATH };
}
