import type { ComputeNodesClient } from "@matrix-os/client";
import { READINESS_CHECKS, type ComputeNode, type PendingEnrollment, type Readiness } from "@matrix-os/contracts/compute-nodes";
import { fixtureCall, minutesAgo, type FixtureOptions } from "../studio-section/fixture.js";

const CHECK_LABELS: Record<(typeof READINESS_CHECKS)[number], string> = {
  transport: "Transport reachable", identity: "Identity & non-root boundary", engine: "Terminal engine running", capacity: "Capacity reporting", power: "Power & lid guard",
};

/** In-memory `ComputeNodesClient` for the skeleton (flag `studio_v2_compute_nodes`). */
export function createComputeNodesFixtureClient(options: FixtureOptions = {}): ComputeNodesClient {
  const now = options.now ?? (() => new Date());
  const empty = options.scenario === "empty";
  let nodes: ComputeNode[] = empty ? [] : [
    { id: "node-build", displayName: "build-server", os: "linux", arch: "x86_64", footprint: "full", transport: "tailscale", profile: "standard", agentVersion: "0.1.0", hasBrowser: true, online: true, lastSeenAt: minutesAgo(now, 0), capacity: { memory: { totalBytes: 32e9, availableBytes: 11e9, swapUsedBytes: 0 }, cpu: { cores: 16, load1m: 6.2 }, disk: { freeBytes: 210e9 }, power: { onAc: true, batteryPct: null, lidInhibitActive: false }, maxConcurrentAgents: 6 }, issue: null, revision: 3 },
    { id: "node-thinkpad", displayName: "old-thinkpad", os: "linux", arch: "x86_64", footprint: "lightweight", transport: "ssh", profile: "low_ram", agentVersion: "0.1.0", hasBrowser: false, online: false, lastSeenAt: minutesAgo(now, 14), capacity: null, issue: { kind: "asleep", message: "old-thinkpad went to sleep 14 min ago. Queued jobs are held; nothing was lost.", fixCommand: "matrix node power --keep-awake-ac on" }, revision: 1 },
  ];
  let approved: string | null = null;

  const pending = (userCode: string): PendingEnrollment => ({
    userCode, hostname: "kiki-staging", os: "linux", arch: "arm64", ramBytes: 8e9, diskFreeBytes: 96e9, uid: 1000, transport: "tailscale",
    fingerprint: "SHA256:Qm9vYmFyYmF6cXV4cXV1eGZvb2Jhcg", ipPrefix: "100.64.12.0/24", status: approved === userCode ? "approved" : "pending", expiresAt: minutesAgo(now, -15),
  });

  return {
    installCommand: (input, call) => fixtureCall(options, () => ({
      command: input.transport === "ssh" ? "matrix join ssh://user@host" : `curl -fsSL https://get.matrix-os.com | sh -s -- --join --pair K7M4-P9Q2${input.footprint === "full" ? " --full" : ""}${input.browserSidecar ? " --browser" : ""}`,
      sha256: "0".repeat(64), userCode: "K7M4-P9Q2", expiresAt: minutesAgo(now, -15),
    }), call?.signal),
    enrollments: {
      lookup: ({ userCode }, call) => fixtureCall(options, () => pending(userCode), call?.signal),
      decide: ({ userCode, decision }, call) => fixtureCall(options, () => {
        if (decision === "deny") return { status: "denied" as const, nodeId: null };
        approved = userCode;
        return { status: "approved" as const, nodeId: "node-kiki" };
      }, call?.signal),
    },
    readiness: ({ nodeId }, call) => fixtureCall(options, (): Readiness => ({
      nodeId, checks: READINESS_CHECKS.map((id, index) => ({ id, label: CHECK_LABELS[id], state: index < 3 ? "ok" : index === 3 ? "running" : "pending", detail: null })),
    }), call?.signal),
    list: (call) => fixtureCall(options, () => nodes, call?.signal),
    update: ({ nodeId, displayName, baseRevision }, call) => fixtureCall(options, () => {
      const node = nodes.find((entry) => entry.id === nodeId);
      if (!node) throw new Error("not_found");
      if (node.revision !== baseRevision) throw new Error("conflict");
      const next = { ...node, displayName: displayName ?? node.displayName, revision: node.revision + 1 };
      nodes = nodes.map((entry) => (entry.id === nodeId ? next : entry));
      return next;
    }, call?.signal),
    remove: ({ nodeId, confirmName }, call) => fixtureCall(options, () => {
      const node = nodes.find((entry) => entry.id === nodeId);
      if (!node || node.displayName !== confirmName) throw new Error("invalid_request");
      nodes = nodes.filter((entry) => entry.id !== nodeId);
    }, call?.signal),
  };
}
