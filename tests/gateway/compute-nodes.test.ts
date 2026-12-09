import { generateKeyPairSync } from "node:crypto";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ComputeNodeSchema, PendingEnrollmentSchema, ReadinessSchema } from "@matrix-os/contracts/compute-nodes";
import { buildInstallCommand, createComputeNodesService, deriveReadiness, OwnerRateLimiter } from "../../packages/gateway/src/compute-nodes/service.js";
import {
  bootstrapComputeNodesDatabase, ComputeNodesStore, ComputeStoreError, MAX_OPEN_PER_OWNER, type ComputeNodesDatabase, type EnrollmentHost,
} from "../../packages/gateway/src/compute-nodes/store.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const OWNER = "user_owner";
const OTHER = "user_other";
const SHA = "a".repeat(64);
const host: EnrollmentHost = {
  hostname: "old-thinkpad", os: "linux", osLabel: "Ubuntu 24.04", arch: "x86_64", cpuCores: 4, ramBytes: 8e9, diskFreeBytes: 142e9, uid: 1000, reachAddress: "100.88.14.9", agentVersion: "0.4.0",
};
const publicKey = () => (generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }) as { x: string }).x;
const request = { os: "linux", footprint: "lightweight", transport: "tailscale", browserSidecar: false, keepAwake: true } as const;

describe("compute nodes store", () => {
  let engine: Awaited<ReturnType<typeof createTestPGlite>>;
  let db: Kysely<ComputeNodesDatabase>;
  let now: number;
  let store: ComputeNodesStore;

  beforeEach(async () => {
    engine = await createTestPGlite();
    db = new Kysely<ComputeNodesDatabase>({ dialect: engine.dialect });
    await bootstrapComputeNodesDatabase(db);
    await bootstrapComputeNodesDatabase(db);
    now = Date.parse("2026-12-09T10:00:00Z");
    store = new ComputeNodesStore(db, () => new Date(now));
  });
  afterEach(async () => {
    await db.destroy();
  });

  async function enroll(userCode: string, owner = OWNER) {
    await store.openEnrollment(owner, { userCode, publicKey: publicKey(), host, transport: "tailscale", requesterIpPrefix: "100.88.14.0/24" });
  }

  // Fault: the command leaks a credential, or each option toggle mints a new code.
  it("puts only a single-use pair code in the command and reuses a fresh code", async () => {
    const service = createComputeNodesService(store, { installerSha256: SHA });
    const first = await service.installCommand(OWNER, request);
    expect(first.command).toBe(`curl -fsSL https://get.matrix-os.com | sh -s -- --join --pair ${first.userCode} --tailscale --keep-awake-ac`);
    expect(first.userCode).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(first.sha256).toBe(SHA);
    const again = await service.installCommand(OWNER, { ...request, browserSidecar: true });
    expect(again.userCode).toBe(first.userCode);
    expect(again.command).toContain("--browser");
    now += 11 * 60_000;
    expect((await service.installCommand(OWNER, request)).userCode).not.toBe(first.userCode);
  });

  it("refuses to hand out a command without the published installer checksum", async () => {
    const service = createComputeNodesService(store, { installerSha256: undefined });
    await expect(service.installCommand(OWNER, request)).rejects.toMatchObject({ code: "unavailable" });
  });

  it("caps open codes per owner", async () => {
    for (let index = 0; index < MAX_OPEN_PER_OWNER; index += 1) {
      await store.issuePairCode(OWNER, request);
      now += 10 * 60_000 + 1;
      // Keep every code alive: they expire after 15 minutes.
      await db.updateTable("compute_pair_codes").set({ expires_at: new Date(now + 60 * 60_000) }).execute();
    }
    await expect(store.issuePairCode(OWNER, request)).rejects.toMatchObject({ code: "capacity" });
  });

  // Fault: one code admits two machines, or an expired code still opens an enrollment.
  it("lets one code open one enrollment before it expires", async () => {
    const { userCode } = await store.issuePairCode(OWNER, request);
    await enroll(userCode);
    await expect(enroll(userCode)).rejects.toMatchObject({ code: "code_expired" });
    const late = await store.issuePairCode(OTHER, request);
    now += 16 * 60_000;
    await expect(enroll(late.userCode, OTHER)).rejects.toBeInstanceOf(ComputeStoreError);
  });

  it("shows the approval card only to its owner and only while pending", async () => {
    const { userCode } = await store.issuePairCode(OWNER, request);
    await enroll(userCode);
    const card = await store.lookup(OWNER, userCode);
    expect(PendingEnrollmentSchema.parse(card)).toMatchObject({ hostname: "old-thinkpad", uid: 1000, osLabel: "Ubuntu 24.04", handshakeVerified: true });
    expect(card.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    await expect(store.lookup(OTHER, userCode)).rejects.toMatchObject({ code: "not_found" });
    now += 16 * 60_000;
    await expect(store.lookup(OWNER, userCode)).rejects.toMatchObject({ code: "not_found" });
  });

  // Fault: a replayed approval creates a second node, or a denied machine is added later.
  it("decides once: approval adds the node, a second decision finds nothing", async () => {
    const { userCode } = await store.issuePairCode(OWNER, request);
    await enroll(userCode);
    const approved = await store.decide(OWNER, userCode, "approve");
    expect(approved.status).toBe("approved");
    await expect(store.decide(OWNER, userCode, "approve")).rejects.toMatchObject({ code: "not_found" });
    const nodes = await store.list(OWNER);
    expect(nodes).toHaveLength(1);
    expect(ComputeNodeSchema.parse(nodes[0])).toMatchObject({ id: approved.nodeId, displayName: "old-thinkpad", online: false, revision: 1 });
    const denied = await store.issuePairCode(OWNER, request);
    now += 11 * 60_000;
    const fresh = await store.issuePairCode(OWNER, request);
    expect(fresh.userCode).not.toBe(denied.userCode);
    await enroll(fresh.userCode);
    expect(await store.decide(OWNER, fresh.userCode, "deny")).toEqual({ status: "denied", nodeId: null });
    expect(await store.list(OWNER)).toHaveLength(1);
  });

  // Fault: a stale tab overwrites a rename, or Remove without the typed name revokes a key.
  it("guards rename and remove with the base revision and the typed name", async () => {
    const { userCode } = await store.issuePairCode(OWNER, request);
    await enroll(userCode);
    const { nodeId } = await store.decide(OWNER, userCode, "approve");
    const renamed = await store.update(OWNER, { nodeId: nodeId!, baseRevision: 1, displayName: "thinkpad-x220", keepAwakeOnAc: true });
    expect(renamed).toMatchObject({ displayName: "thinkpad-x220", keepAwakeOnAc: true, revision: 2 });
    await expect(store.update(OWNER, { nodeId: nodeId!, baseRevision: 1, displayName: "stale" })).rejects.toMatchObject({ code: "conflict" });
    await expect(store.update(OTHER, { nodeId: nodeId!, baseRevision: 2, displayName: "x" })).rejects.toMatchObject({ code: "not_found" });
    await expect(store.remove(OWNER, { nodeId: nodeId!, confirmName: "old-thinkpad", baseRevision: 2 })).rejects.toMatchObject({ code: "conflict" });
    await store.remove(OWNER, { nodeId: nodeId!, confirmName: "thinkpad-x220", baseRevision: 2 });
    expect(await store.list(OWNER)).toEqual([]);
  });

  it("derives the five readiness checks from what the node reported", async () => {
    const { userCode } = await store.issuePairCode(OWNER, request);
    await enroll(userCode);
    const { nodeId } = await store.decide(OWNER, userCode, "approve");
    const service = createComputeNodesService(store, { installerSha256: SHA, now: () => new Date(now) });
    const before = await service.readiness(OWNER, nodeId!);
    expect(ReadinessSchema.parse(before).checks.map((check) => check.state)).toEqual(["running", "pending", "pending", "pending", "pending"]);
    await db.updateTable("compute_nodes").set({
      last_seen_at: new Date(now), latency_ms: 22, engine_version: "0.1.23",
      capacity: JSON.stringify({ memory: { totalBytes: 8e9, availableBytes: 6.2e9, swapUsedBytes: 0 }, pressure: { kind: "linux_psi", someAvg10: 0.4 }, pressureLevel: "ok", cpu: { cores: 4, load1m: 0.6 }, disk: { freeBytes: 1e11 }, power: { onAc: true, batteryPct: null, lidInhibitActive: true }, maxConcurrentAgents: 3 }),
    }).execute();
    const after = await service.readiness(OWNER, nodeId!);
    expect(after.checks.map((check) => check.state)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(after.checks[0]!.detail).toBe("Tailscale · 22 ms");
    expect(after.checks[2]!.detail).toBe("herdr-core 0.1.23");
  });
});

describe("compute nodes helpers", () => {
  it("rate-limits lookups per owner and evicts the oldest owner", () => {
    let at = 0;
    const limiter = new OwnerRateLimiter(2, 1_000, 2, () => at);
    expect([limiter.allow("a"), limiter.allow("a"), limiter.allow("a")]).toEqual([true, true, false]);
    at = 1_001;
    expect(limiter.allow("a")).toBe(true);
    limiter.allow("b");
    limiter.allow("c");
    expect(limiter.allow("a")).toBe(true);
  });

  it("builds SSH commands without Tailscale flags", () => {
    expect(buildInstallCommand("K7M4-P9Q2", { ...request, transport: "ssh", footprint: "full", keepAwake: false })).toBe("curl -fsSL https://get.matrix-os.com | sh -s -- --join --pair K7M4-P9Q2 --full");
  });

  it("fails the transport check when the node is unreachable from outside", () => {
    const node = ComputeNodeSchema.parse({
      id: "n1", displayName: "n", os: "linux", osLabel: "Ubuntu", hardwareLabel: null, arch: "x86_64", footprint: "lightweight", transport: "ssh", latencyMs: null, profile: "standard",
      agentVersion: "0.4.0", updateAvailable: null, hasBrowser: false, keepAwakeOnAc: false, online: true, runningAgents: 0, reclaimableBytes: null, lastSeenAt: new Date(0).toISOString(),
      capacity: null, issues: [{ kind: "nat_unreachable", message: "Router blocks SSH.", fixCommand: "matrix node tailscale on" }], revision: 1,
    });
    expect(deriveReadiness(node, null, 1_000).checks[0]!.state).toBe("failed");
  });
});
