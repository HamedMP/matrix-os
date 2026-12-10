import { buildComputeNodeInstallCommand, COMPUTE_NODE_INSTALLER_URL, type ComputeNode, type InstallCommand, type InstallCommandRequest, type Readiness, type ReadinessCheck } from "@matrix-os/contracts/compute-nodes";
import { ComputeNodesStore, ComputeStoreError } from "./store.js";

export const INSTALLER_URL = COMPUTE_NODE_INSTALLER_URL;
/** Heartbeats arrive every 15-60 s; three missed idle beats count as offline. */
export const ONLINE_WINDOW_MS = 3 * 60_000;

/** Per-owner sliding window for lookups and decisions: a typed code cannot be guessed by retrying. */
export class OwnerRateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly limit: number, private readonly windowMs: number, private readonly maxOwners = 1_024, private readonly now: () => number = Date.now) {}

  allow(ownerId: string): boolean {
    const at = this.now();
    const recent = (this.hits.get(ownerId) ?? []).filter((time) => at - time < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(ownerId, recent);
      return false;
    }
    recent.push(at);
    this.hits.delete(ownerId);
    this.hits.set(ownerId, recent);
    // LRU cap: the oldest owner entry goes first.
    while (this.hits.size > this.maxOwners) this.hits.delete(this.hits.keys().next().value!);
    return true;
  }
}

/** The one-line command, as the platform issuer builds it (default platform). */
export function buildInstallCommand(userCode: string, request: InstallCommandRequest): string {
  return buildComputeNodeInstallCommand(userCode, request);
}

const TITLES: Record<ReadinessCheck["id"], string> = {
  transport: "Transport", identity: "Non-root identity", engine: "Terminal engine", capacity: "Capacity stream", power: "Power guard",
};

/** The five checks (spec 2798 §3.3), derived from what the node's signed heartbeats reported. */
export function deriveReadiness(node: ComputeNode, engineVersion: string | null, now: number): Readiness {
  const seen = node.lastSeenAt ? now - Date.parse(node.lastSeenAt) < ONLINE_WINDOW_MS : false;
  const transport = node.transport === "tailscale" ? "Tailscale" : node.transport === "ssh" ? "SSH" : "Direct";
  const check = (id: ReadinessCheck["id"], state: ReadinessCheck["state"], detail: string | null): ReadinessCheck => ({ id, label: TITLES[id], state, detail });
  const capacity = node.capacity;
  const failedReach = node.issues.some((issue) => issue.kind === "nat_unreachable" || issue.kind === "host_key_changed");
  return {
    nodeId: node.id,
    checks: [
      check("transport", failedReach ? "failed" : seen ? "ok" : "running", seen ? `${transport}${node.latencyMs === null ? "" : ` · ${node.latencyMs} ms`}` : null),
      // The enrollment refused uid 0, and the node signs every request with its own key.
      check("identity", seen ? "ok" : "pending", seen ? "Non-root · signed heartbeats" : null),
      check("engine", engineVersion ? "ok" : seen ? "running" : "pending", engineVersion ? `herdr-core ${engineVersion}` : null),
      check("capacity", capacity ? "ok" : seen ? "running" : "pending", capacity ? `${(capacity.memory.availableBytes / 1e9).toFixed(1)} GB free · ${capacity.pressureLevel}` : null),
      check("power", capacity ? "ok" : "pending", capacity ? (capacity.power.onAc ? (node.keepAwakeOnAc ? "Keep awake on AC ready" : "On AC") : "On battery") : null),
    ],
  };
}

export interface ComputeNodesService {
  installCommand(ownerId: string, request: InstallCommandRequest): Promise<InstallCommand>;
  readiness(ownerId: string, nodeId: string): Promise<Readiness>;
  store: ComputeNodesStore;
}

/**
 * The installer's published SHA-256 comes from `MATRIX_NODE_INSTALLER_SHA256` (set by the WS-2 release).
 * Without it the command is unavailable rather than unverifiable.
 */
export function createComputeNodesService(store: ComputeNodesStore, deps: { installerSha256: string | undefined; now?: () => Date }): ComputeNodesService {
  const now = deps.now ?? (() => new Date());
  return {
    store,
    async installCommand(ownerId, request) {
      const sha256 = deps.installerSha256?.trim().toLowerCase();
      if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) throw new ComputeStoreError("unavailable");
      const { userCode, expiresAt } = await store.issuePairCode(ownerId, {
        footprint: request.footprint, transport: request.transport, browserSidecar: request.browserSidecar, keepAwake: request.keepAwake,
      });
      return { command: buildInstallCommand(userCode, request), sha256, userCode, expiresAt };
    },
    async readiness(ownerId, nodeId) {
      const { node, engineVersion } = await store.get(ownerId, nodeId);
      return deriveReadiness(node, engineVersion, now().getTime());
    },
  };
}
