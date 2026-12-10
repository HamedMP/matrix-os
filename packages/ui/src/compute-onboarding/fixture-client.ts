import type { ComputeNodesClient } from "@matrix-os/client";
import { READINESS_CHECKS, type CapacitySample, type ComputeNode, type PendingEnrollment, type Readiness } from "@matrix-os/contracts/compute-nodes";
import { fixtureCall, minutesAgo, type FixtureOptions } from "../studio-section/fixture.js";
import { READINESS_TITLES } from "./compute-model.js";

export interface ComputeFixtureOptions extends FixtureOptions {
  /** Lookups of the wizard's own code that return "not found" before a machine claims it (default 1). */
  claimAfterLookups?: number;
}

export const FIXTURE_PAIR_CODE = "K7M4-P9Q2";

const READINESS_DETAILS: Record<(typeof READINESS_CHECKS)[number], string> = {
  transport: "Tailscale direct · 22 ms", identity: "hamed (uid 1000) · ~/.local/bin", engine: "herdr-core 0.1.23 · linger on", capacity: "6.2 GB free · PSI 0.4% · 15 s", power: "Keep awake on AC ready",
};

const capacity = (total: number, available: number, pressure: CapacitySample["pressure"], level: CapacitySample["pressureLevel"], cores: number, load: number, disk: number, maxAgents: number, onAc = true): CapacitySample => ({
  memory: { totalBytes: total * 1e9, availableBytes: available * 1e9, swapUsedBytes: 0 }, pressure, pressureLevel: level,
  cpu: { cores, load1m: load }, disk: { freeBytes: disk * 1e9 }, power: { onAc, batteryPct: onAc ? null : 64, lidInhibitActive: onAc }, maxConcurrentAgents: maxAgents,
});

function seedNodes(now: () => Date): ComputeNode[] {
  const base = { arch: "x86_64", footprint: "lightweight" as const, agentVersion: "0.4.0", updateAvailable: null, hasBrowser: false, keepAwakeOnAc: false, online: true, runningAgents: 0, reclaimableBytes: null, lastSeenAt: minutesAgo(now, 0), issues: [], revision: 1 };
  return [
    {
      ...base, id: "node-thinkpad", displayName: "old-thinkpad", os: "linux", osLabel: "Ubuntu 24.04", hardwareLabel: "Laptop", transport: "tailscale", latencyMs: 22, profile: "standard", keepAwakeOnAc: true,
      capacity: capacity(8, 6.2, { kind: "linux_psi", someAvg10: 0.4 }, "ok", 4, 0.6, 142, 3),
      issues: [
        { kind: "nat_unreachable", message: "Router blocks SSH and Tailscale is off.", fixCommand: "matrix node tailscale on" },
        { kind: "asleep", message: "Lid closed 14 m ago. 2 queued jobs held.", fixCommand: "matrix node power --keep-awake-ac on" },
      ],
    },
    {
      ...base, id: "node-mac-mini", displayName: "mac-mini-studio", os: "macos", osLabel: "macOS 15.2", hardwareLabel: "M2 Pro", arch: "arm64", transport: "desktop_link", latencyMs: 4, profile: "standard",
      hasBrowser: true, updateAvailable: "0.4.1", runningAgents: 3, capacity: capacity(32, 19.4, { kind: "macos_level", macosLevel: "normal" }, "ok", 10, 2.1, 410, 6), revision: 4,
    },
    {
      ...base, id: "node-build", displayName: "build-server", os: "linux", osLabel: "Debian 12", hardwareLabel: "Server", transport: "ssh", latencyMs: 18, profile: "standard", reclaimableBytes: 4.8e9,
      capacity: capacity(64, 5.1, { kind: "linux_psi", someAvg10: 14 }, "critical", 16, 11.2, 1100, 8),
      issues: [{ kind: "path_not_set", message: "Installed without sudo; PATH not updated yet.", fixCommand: "echo 'export PATH=\"$HOME/.local/bin:$PATH\"' >> ~/.bashrc" }], revision: 3,
    },
    {
      ...base, id: "node-pi", displayName: "pi5-homelab", os: "raspberry_pi", osLabel: "Raspberry Pi", hardwareLabel: "arm64", arch: "arm64", transport: "tailscale", latencyMs: 31, profile: "low_ram",
      capacity: capacity(2, 1.4, { kind: "linux_psi", someAvg10: 0.1 }, "ok", 4, 0.2, 48, 1),
      issues: [{ kind: "low_ram", message: "2 GB RAM limits node to 1 terminal agent.", fixCommand: null }],
    },
  ];
}

/** In-memory `ComputeNodesClient` behind `studio_v2_compute_nodes` and in tests (Figma 87.1-87.4 data). */
export function createComputeNodesFixtureClient(options: ComputeFixtureOptions = {}): ComputeNodesClient {
  const now = options.now ?? (() => new Date());
  let nodes: ComputeNode[] = options.scenario === "empty" ? [] : seedNodes(now);
  let claimLookups = 0;
  const decided = new Map<string, "approved" | "denied">();
  const readinessCalls = new Map<string, number>();

  const pending = (userCode: string): PendingEnrollment => ({
    userCode, hostname: "old-thinkpad", os: "linux", osLabel: "Ubuntu 24.04", arch: "x86_64", cpuCores: 4, ramBytes: 8e9, diskFreeBytes: 142e9, uid: 1000, transport: "tailscale",
    reachAddress: "100.88.14.9", fingerprint: "SHA256:9f8aQm9vYmFyYmF6cXV4cXV1eGZvb2Jhcg4c21", handshakeVerified: true, ipPrefix: "100.88.14.0/24",
    status: decided.get(userCode) ?? "pending", expiresAt: minutesAgo(now, -13.7),
  });

  const findNode = (nodeId: string): ComputeNode => {
    const node = nodes.find((entry) => entry.id === nodeId);
    if (!node) throw new Error("not_found");
    return node;
  };

  return {
    installCommand: (input, call) => fixtureCall(options, () => ({
      command: `curl -fsSL https://get.matrix-os.com | sh -s -- --join --pair ${FIXTURE_PAIR_CODE}${input.transport === "tailscale" ? "" : " --ssh"}${input.footprint === "full" ? " --full" : ""}${input.browserSidecar ? " --browser" : ""}`,
      sha256: "0".repeat(64), userCode: FIXTURE_PAIR_CODE, expiresAt: minutesAgo(now, -15),
    }), call?.signal),
    enrollments: {
      lookup: ({ userCode }, call) => fixtureCall(options, () => {
        if (userCode === FIXTURE_PAIR_CODE && claimLookups++ < (options.claimAfterLookups ?? 1)) throw new Error("not_found");
        return pending(userCode);
      }, call?.signal),
      decide: ({ userCode, decision }, call) => fixtureCall(options, () => {
        if (decision === "deny") {
          decided.set(userCode, "denied");
          return { status: "denied" as const, nodeId: null };
        }
        decided.set(userCode, "approved");
        return { status: "approved" as const, nodeId: "node-new" };
      }, call?.signal),
    },
    readiness: ({ nodeId }, call) => fixtureCall(options, (): Readiness => {
      const step = (readinessCalls.get(nodeId) ?? 0) + 1;
      readinessCalls.set(nodeId, step);
      return {
        nodeId,
        checks: READINESS_CHECKS.map((id, index) => ({
          id, label: READINESS_TITLES[id], state: index < step ? "ok" : index === step ? "running" : "pending", detail: index <= step ? READINESS_DETAILS[id] : null,
        })),
      };
    }, call?.signal),
    list: (call) => fixtureCall(options, () => nodes, call?.signal),
    update: ({ nodeId, displayName, keepAwakeOnAc, requestUpdate, baseRevision }, call) => fixtureCall(options, () => {
      const node = findNode(nodeId);
      if (node.revision !== baseRevision) throw new Error("conflict");
      const next: ComputeNode = {
        ...node, displayName: displayName ?? node.displayName, keepAwakeOnAc: keepAwakeOnAc ?? node.keepAwakeOnAc,
        agentVersion: requestUpdate && node.updateAvailable ? node.updateAvailable : node.agentVersion, updateAvailable: requestUpdate ? null : node.updateAvailable, revision: node.revision + 1,
      };
      nodes = nodes.map((entry) => (entry.id === nodeId ? next : entry));
      return next;
    }, call?.signal),
    remove: ({ nodeId, confirmName, baseRevision }, call) => fixtureCall(options, () => {
      const node = findNode(nodeId);
      if (node.displayName !== confirmName) throw new Error("invalid_request");
      if (node.revision !== baseRevision) throw new Error("conflict");
      nodes = nodes.filter((entry) => entry.id !== nodeId);
    }, call?.signal),
  };
}
