// Studio's "Add a computer" and Computers views (Figma 87.1-87.3) read the platform's one owner-bound
// enrollment and node through negotiated Studio projections. Faults caught: a field the platform never
// observed is shown as a made-up value; another owner's machine is visible; the mobile/daemon bodies
// change under their callers.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import {
  ComputeNodeEnrollStartResponseSchema, ComputeNodeSchema, computeNodeSigningMessage, EnrollmentDecisionSchema, PendingEnrollmentSchema, ReadinessSchema,
} from "@matrix-os/contracts/compute-nodes";
import { createTestPlatformDb, destroyTestPlatformDb } from "../native-platform-db-test-helper.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { createApp } from "../../../packages/platform/src/main.js";
import { stubOrchestrator } from "../proxy-routing-test-utils.js";
import { createManagedEnrollmentApp } from "../../../packages/platform/src/compute-nodes/managed-enrollment-app.js";
import { migrateComputeEnrollment } from "../../../packages/platform/src/compute-nodes/enrollment-migration.js";
import { migrateComputeNetwork } from "../../../packages/platform/src/compute-nodes/network-migration.js";
import { migrateWizardPairCodes } from "../../../packages/platform/src/compute-nodes/wizard-pair-codes.js";

let db: PlatformDB | undefined;
let activeApp: ReturnType<typeof createApp> | undefined;
afterEach(async () => {
  await activeApp?.shutdownStore();
  await destroyTestPlatformDb(db);
});

const host = { hostname: "old-thinkpad", arch: "x86_64", os: "linux", ramBytes: 8e9, diskFreeBytes: 1.4e11, uid: 1000, agentVersion: "0.1.0", wsl: false };
const wizard = { os: "linux", footprint: "lightweight", transport: "ssh", browserSidecar: false, keepAwake: true };

async function setup() {
  ({ db } = await createTestPlatformDb());
  await migrateComputeEnrollment(db.executor);
  await migrateComputeNetwork(db.executor);
  await migrateWizardPairCodes(db.executor);
  const owners: Record<string, string> = { "Bearer owner-a": "owner_a", "Bearer owner-b": "owner_b" };
  const routes = createManagedEnrollmentApp({ db, publicOrigin: "https://matrix.example", canIssue: async () => true, installerSha256: "c".repeat(64),
    humanOwner: async (request) => owners[request.headers.get("authorization") ?? ""] ?? null });
  const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: "test-only", computeNetworkRoutes: routes });
  activeApp = app;
  const post = (path: string, data: object, headers: Record<string, string> = {}) => app.request(path, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data),
  });
  const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });
  return { post, get, a: { authorization: "Bearer owner-a" }, b: { authorization: "Bearer owner-b" } };
}

async function startNode(post: Awaited<ReturnType<typeof setup>>["post"], a: Record<string, string>) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { userCode } = await (await post("/api/auth/compute-enrollments/studio/install-command", wizard, a)).json();
  const started = ComputeNodeEnrollStartResponseSchema.parse(await (await post("/api/compute-nodes/enroll/start", {
    publicKey: publicKey.export({ format: "jwk" }).x, footprint: "lightweight", transport: "ssh", pairCode: userCode, host,
  })).json());
  return { userCode: userCode as string, started, privateKey };
}

it("shows the pending machine to its owner only, with unobserved facts left unknown", async () => {
  const { post, a, b } = await setup();
  const { userCode } = await startNode(post, a);
  expect((await post("/api/auth/compute-enrollments/studio/lookup", { userCode })).status).toBe(401);
  expect((await post("/api/auth/compute-enrollments/studio/lookup", { userCode }, b)).status).toBe(404);
  const response = await post("/api/auth/compute-enrollments/studio/lookup", { userCode }, a);
  expect(response.status).toBe(200);
  const pending = PendingEnrollmentSchema.parse(await response.json());
  expect(pending).toMatchObject({
    userCode, hostname: "old-thinkpad", os: "linux", arch: "x86_64", ramBytes: 8e9, diskFreeBytes: 1.4e11, uid: 1000, transport: "ssh", status: "pending",
    // The wire carries no OS version, core count or handshake proof for this enrollment.
    osLabel: null, cpuCores: null, handshakeVerified: null, reachAddress: null,
  });
  expect(pending.fingerprint).toMatch(/^SHA256:/);
  // The plain owner lookup keeps its own body.
  expect(await (await post("/api/auth/compute-enrollments/lookup", { userCode }, a)).json()).toHaveProperty("nonRoot", true);
});

it("decides once, for the owner only, and lists the paired node with what its heartbeat reported", async () => {
  const { post, get, a, b } = await setup();
  const { userCode, started, privateKey } = await startNode(post, a);
  expect((await post("/api/auth/compute-enrollments/studio/decide", { userCode, decision: "approve" }, b)).status).toBe(404);
  const decision = EnrollmentDecisionSchema.parse(await (await post("/api/auth/compute-enrollments/studio/decide", { userCode, decision: "approve" }, a)).json());
  expect(decision.status).toBe("approved");
  expect(decision.nodeId).toEqual(expect.any(String));
  expect((await post("/api/auth/compute-enrollments/studio/decide", { userCode, decision: "approve" }, a)).status).toBe(404);

  // Before a heartbeat: listed, offline, no capacity.
  const before = (await (await get("/api/auth/compute-nodes/studio", a)).json()).items;
  expect(before).toHaveLength(1);
  expect(ComputeNodeSchema.parse(before[0])).toMatchObject({ id: decision.nodeId, online: false, capacity: null, lastSeenAt: null });

  const ready = await (await post("/api/compute-nodes/enroll/poll", { deviceCode: started.deviceCode })).json();
  const beatPath = "/api/compute-nodes/heartbeat";
  const fixture = JSON.parse(await readFile(new URL("../../../crates/matrix-node/tests/fixtures/heartbeat-request.json", import.meta.url), "utf8"));
  const nonce = randomBytes(16).toString("base64url");
  const timestampMs = Date.now();
  const bytes = computeNodeSigningMessage({ ownerId: "owner_a", nodeId: ready.nodeId, revision: ready.revision, nonce, timestampMs, method: "POST", path: beatPath,
    bodySha256: createHash("sha256").update(JSON.stringify(fixture)).digest("hex") });
  expect((await post(beatPath, fixture, {
    "x-matrix-node-id": ready.nodeId, "x-matrix-node-timestamp": String(timestampMs), "x-matrix-node-nonce": nonce,
    "x-matrix-node-signature": sign(null, Buffer.from(bytes), privateKey).toString("base64url"),
  })).status).toBe(200);

  const after = await (await get("/api/auth/compute-nodes/studio", a)).json();
  const node = ComputeNodeSchema.parse(after.items[0]);
  expect(node).toMatchObject({
    id: decision.nodeId, displayName: "old-thinkpad", os: "linux", osLabel: null, arch: "x86_64", footprint: "lightweight", transport: "ssh",
    latencyMs: null, profile: fixture.capacity.profile, agentVersion: fixture.agentVersion, hasBrowser: false, keepAwakeOnAc: true, online: true,
    runningAgents: fixture.capacity.agentFootprints.length, issues: [],
  });
  expect(node.capacity).toMatchObject({ memory: { totalBytes: fixture.capacity.memory.totalBytes, availableBytes: fixture.capacity.memory.availableBytes },
    pressureLevel: fixture.capacity.pressureState.level, maxConcurrentAgents: fixture.capacity.maxConcurrentAgents });
  expect(await (await get("/api/auth/compute-nodes/studio", b)).json()).toEqual({ items: [] });

  expect((await get(`/api/auth/compute-nodes/studio/${node.id}/readiness`, b)).status).toBe(404);
  const readiness = ReadinessSchema.parse(await (await get(`/api/auth/compute-nodes/studio/${node.id}/readiness`, a)).json());
  expect(readiness.checks.find((check) => check.id === "capacity")?.state).toBe("ok");
  // The plain owner list keeps its own body.
  expect(await (await get("/api/auth/compute-nodes", a)).json()).toHaveProperty("nodes");
});

// Studio never offers a root machine for approval (matrix-node runs as the invoking user only).
it("refuses to show a machine that enrolled as root", async () => {
  const { post, a } = await setup();
  const { publicKey } = generateKeyPairSync("ed25519");
  const { userCode } = await (await post("/api/auth/compute-enrollments/studio/install-command", wizard, a)).json();
  expect((await post("/api/compute-nodes/enroll/start", {
    publicKey: publicKey.export({ format: "jwk" }).x, footprint: "lightweight", transport: "ssh", pairCode: userCode, host: { ...host, uid: 0 },
  })).status).toBe(200);
  const response = await post("/api/auth/compute-enrollments/studio/lookup", { userCode }, a);
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: "forbidden" });
});

it("denies a pending machine", async () => {
  const { post, a } = await setup();
  const { userCode } = await startNode(post, a);
  expect(await (await post("/api/auth/compute-enrollments/studio/decide", { userCode, decision: "deny" }, a)).json()).toEqual({ status: "denied", nodeId: null });
  expect((await post("/api/auth/compute-enrollments/studio/lookup", { userCode }, a)).status).toBe(404);
});

// Figma 87.3 subline "Ubuntu 24.04 · Laptop · Free": the node describes its machine in the heartbeat (matrix-node
// ea1d44a677, fixture shared with the Rust node). Faults caught: the description is dropped, a stale one outlives the
// node's silence, or a label the node would never send (control characters, unknown machine type) is accepted.
it("shows the OS label and machine type the node's heartbeat reported, and only while it keeps reporting them", async () => {
  const { post, get, a } = await setup();
  const { userCode, started, privateKey } = await startNode(post, a);
  await post("/api/auth/compute-enrollments/studio/decide", { userCode, decision: "approve" }, a);
  const ready = await (await post("/api/compute-nodes/enroll/poll", { deviceCode: started.deviceCode })).json();
  const beatPath = "/api/compute-nodes/heartbeat";
  const beat = (body: object) => {
    const nonce = randomBytes(16).toString("base64url");
    const timestampMs = Date.now();
    const bytes = computeNodeSigningMessage({ ownerId: "owner_a", nodeId: ready.nodeId, revision: ready.revision, nonce, timestampMs, method: "POST", path: beatPath,
      bodySha256: createHash("sha256").update(JSON.stringify(body)).digest("hex") });
    return post(beatPath, body, { "x-matrix-node-id": ready.nodeId, "x-matrix-node-timestamp": String(timestampMs), "x-matrix-node-nonce": nonce,
      "x-matrix-node-signature": sign(null, Buffer.from(bytes), privateKey).toString("base64url") });
  };
  const studioNode = async () => ComputeNodeSchema.parse((await (await get("/api/auth/compute-nodes/studio", a)).json()).items[0]);
  const fixture = async (name: string) => JSON.parse(await readFile(new URL(`../../../crates/matrix-node/tests/fixtures/${name}`, import.meta.url), "utf8"));

  const described = await fixture("heartbeat-request-described.json");
  for (const body of [{ ...described, osLabel: "" }, { ...described, osLabel: "Evil\u001b[2J" }, { ...described, osLabel: " Ubuntu" },
    { ...described, osLabel: "x".repeat(49) }, { ...described, machineType: "mainframe" }]) {
    expect((await beat(body)).status).toBe(400);
  }
  expect((await beat(described)).status).toBe(200);
  expect(await studioNode()).toMatchObject({ osLabel: "Ubuntu 24.04", hardwareLabel: "Laptop" });

  // Heartbeats are at most one per 10 s; move the last one back instead of waiting.
  await db!.executor.updateTable("compute_nodes" as never).set({ last_seen_at: new Date(Date.now() - 60_000) } as never).execute();
  expect((await beat(await fixture("heartbeat-request.json"))).status).toBe(200);
  expect(await studioNode()).toMatchObject({ osLabel: null, hardwareLabel: null });
});
