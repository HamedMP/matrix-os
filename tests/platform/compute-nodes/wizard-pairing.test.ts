import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "kysely";
import { afterEach, expect, it } from "vitest";
import { ComputeNodeEnrollPollResponseSchema, ComputeNodeEnrollStartResponseSchema, computeNodeSigningMessage, InstallCommandSchema } from "@matrix-os/contracts/compute-nodes";
import { createTestPlatformDb, destroyTestPlatformDb } from "../native-platform-db-test-helper.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { createApp } from "../../../packages/platform/src/main.js";
import { stubOrchestrator } from "../proxy-routing-test-utils.js";
import { createManagedEnrollmentApp } from "../../../packages/platform/src/compute-nodes/managed-enrollment-app.js";
import { migrateComputeEnrollment } from "../../../packages/platform/src/compute-nodes/enrollment-migration.js";
import { migrateComputeNetwork } from "../../../packages/platform/src/compute-nodes/network-migration.js";
import { migrateWizardPairCodes, refreshWizardPairCode, WIZARD_PAIR_CODE_MAX_OPEN } from "../../../packages/platform/src/compute-nodes/wizard-pair-codes.js";

let db: PlatformDB | undefined;
let activeApp: ReturnType<typeof createApp> | undefined;
afterEach(async () => {
  await activeApp?.shutdownStore();
  await destroyTestPlatformDb(db);
});

async function setup() {
  ({ db } = await createTestPlatformDb());
  await migrateComputeEnrollment(db.executor);
  await migrateComputeNetwork(db.executor);
  await migrateWizardPairCodes(db.executor);
  const owners: Record<string, string> = { "Bearer owner-a": "owner_a", "Bearer owner-b": "owner_b" };
  // Ordinary pairing: no managed network controller.
  const routes = createManagedEnrollmentApp({ db, publicOrigin: "https://matrix.example", canIssue: async () => true,
    installerSha256: INSTALLER_SHA,
    humanOwner: async (request) => owners[request.headers.get("authorization") ?? ""] ?? null });
  const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: "test-only", computeNetworkRoutes: routes });
  activeApp = app;
  const post = (path: string, data: object, headers: Record<string, string> = {}) => app.request(path, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data),
  });
  return { app, post, a: { authorization: "Bearer owner-a" }, b: { authorization: "Bearer owner-b" } };
}

const INSTALLER_SHA = "c".repeat(64);
const host = { hostname: "old-thinkpad", arch: "x86_64", os: "linux", ramBytes: 8e9, diskFreeBytes: 1.4e11, uid: 1000, agentVersion: "0.1.0", wsl: false };
const wizard = { os: "linux", footprint: "lightweight", transport: "ssh", browserSidecar: false, keepAwake: true };

it("pairs a node with the wizard's code alone, for owner A only, with one approval and one node id", async () => {
  const { app, post, a, b } = await setup();
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");

  // Owner A's wizard registers a code; the owner comes from the session, never the body.
  expect((await post("/api/auth/compute-enrollments/pair-codes", wizard)).status).toBe(401);
  expect((await post("/api/auth/compute-enrollments/pair-codes", { ...wizard, ownerId: "owner_b" }, a)).status).toBe(400);
  const issued = await post("/api/auth/compute-enrollments/pair-codes", wizard, a);
  expect(issued.status).toBe(200);
  const { userCode, expiresAt } = await issued.json();
  expect(userCode).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);
  // Toggling wizard options keeps the same live code.
  expect((await (await post("/api/auth/compute-enrollments/pair-codes", { ...wizard, browserSidecar: true }, a)).json()).userCode).toBe(userCode);

  // The node pairs with the code alone and shows the same code.
  const start = await post("/api/compute-nodes/enroll/start", { publicKey: publicKey.export({ format: "jwk" }).x, footprint: "lightweight", transport: "ssh", pairCode: userCode, host });
  expect(start.status).toBe(200);
  const started = ComputeNodeEnrollStartResponseSchema.parse(await start.json());
  expect(started.userCode).toBe(userCode);
  // The code is single-use: a second machine cannot claim it.
  const other = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x;
  expect((await post("/api/compute-nodes/enroll/start", { publicKey: other, footprint: "lightweight", transport: "ssh", pairCode: userCode, host })).status).toBe(400);
  // An unknown code never silently starts an unbound enrollment.
  expect((await post("/api/compute-nodes/enroll/start", { publicKey: other, footprint: "lightweight", transport: "ssh", pairCode: "ZZZZ-ZZZZ", host })).status).toBe(400);

  // Owner B can neither read, approve nor deny owner A's enrollment.
  expect((await post("/api/auth/compute-enrollments/lookup", { userCode }, b)).status).toBe(404);
  expect((await post("/api/auth/compute-enrollments/approve", { userCode }, b)).status).toBe(404);
  expect((await post("/api/auth/compute-enrollments/deny", { userCode }, b)).status).toBe(404);
  expect(await (await post("/api/compute-nodes/enroll/poll", { deviceCode: started.deviceCode })).json()).toEqual({ status: "pending" });

  // Owner A sees it and approves once; the node learns the same node id and owner A.
  const lookup = await post("/api/auth/compute-enrollments/lookup", { userCode }, a);
  expect(lookup.status).toBe(200);
  expect(await lookup.json()).toMatchObject({ hostname: "old-thinkpad", transport: "ssh" });
  expect((await post("/api/auth/compute-enrollments/approve", { userCode }, a)).ok).toBe(true);
  expect((await post("/api/auth/compute-enrollments/approve", { userCode }, a)).status).toBe(404);
  const ready = ComputeNodeEnrollPollResponseSchema.parse(await (await post("/api/compute-nodes/enroll/poll", { deviceCode: started.deviceCode })).json());
  expect(ready).toMatchObject({ status: "ready", ownerId: "owner_a", displayName: "old-thinkpad" });
  expect(ready).not.toHaveProperty("tailscaleLoginServer");
  const rows = (await sql<{ id: string; owner_id: string }>`SELECT id, owner_id FROM compute_nodes`.execute(db!.executor)).rows;
  expect(rows.map((row) => [row.id, row.owner_id])).toEqual([[(ready as { nodeId: string }).nodeId, "owner_a"]]);
  const approvals = (await sql<{ total: string }>`SELECT count(*) AS total FROM compute_node_enrollments WHERE status = 'approved'`.execute(db!.executor)).rows;
  expect(Number(approvals[0]!.total)).toBe(1);
  // WS-15's signed heartbeat, owner list and readiness use the same node id, for owner A only.
  const node = ready as { nodeId: string; revision: number };
  const beatPath = "/api/compute-nodes/heartbeat";
  const fixture = JSON.parse(await readFile(new URL("../../../crates/matrix-node/tests/fixtures/heartbeat-request.json", import.meta.url), "utf8"));
  const payload = JSON.stringify(fixture);
  const nonce = randomBytes(16).toString("base64url");
  const timestampMs = Date.now();
  const bytes = computeNodeSigningMessage({ ownerId: "owner_a", nodeId: node.nodeId, revision: node.revision, nonce, timestampMs, method: "POST", path: beatPath, bodySha256: createHash("sha256").update(payload).digest("hex") });
  const beat = await post(beatPath, fixture, {
    "x-matrix-node-id": node.nodeId, "x-matrix-node-timestamp": String(timestampMs), "x-matrix-node-nonce": nonce,
    "x-matrix-node-signature": sign(null, Buffer.from(bytes), privateKey).toString("base64url"),
  });
  expect(await beat.json()).toEqual({ status: "ok", displayName: "old-thinkpad" });
  expect(await (await app.request("/api/auth/compute-nodes", { headers: a })).json()).toMatchObject({ nodes: [{ id: node.nodeId, displayName: "old-thinkpad" }] });
  expect(await (await app.request("/api/auth/compute-nodes", { headers: b })).json()).toEqual({ nodes: [] });
  expect((await app.request(`/api/auth/compute-nodes/${node.nodeId}/readiness`, { headers: b })).status).toBe(404);
  const readiness = await (await app.request(`/api/auth/compute-nodes/${node.nodeId}/readiness`, { headers: a })).json();
  expect(readiness.nodeId).toBe(node.nodeId);
  expect(readiness.checks).toEqual(expect.arrayContaining([expect.objectContaining({ id: "capacity", state: "ok" })]));
});

it("binds the issued transport and footprint and keeps the code's original expiry", async () => {
  const { post, a } = await setup();
  const { userCode } = await (await post("/api/auth/compute-enrollments/pair-codes", wizard, a)).json();
  // Age the code by ten minutes: the node gets what is left, not a fresh 15 minutes.
  await sql`UPDATE compute_node_pair_codes SET expires_at = now() + interval '5 minutes'`.execute(db!.executor);
  const key = () => generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x;
  // The wizard issued SSH; a Tailscale start with that code is refused and does not use it up.
  expect((await post("/api/compute-nodes/enroll/start", { publicKey: key(), footprint: "lightweight", transport: "tailscale", pairCode: userCode, host })).status).toBe(400);
  const start = await post("/api/compute-nodes/enroll/start", { publicKey: key(), footprint: "lightweight", transport: "ssh", pairCode: userCode, host });
  expect(start.status).toBe(200);
  expect((await start.json()).expiresIn).toBeLessThanOrEqual(300);
  const row = (await sql<{ expires_at: Date; wizard_options: { transport: string; footprint: string } }>`
    SELECT expires_at, wizard_options FROM compute_node_enrollments WHERE user_code = ${userCode.replace("-", "")}`.execute(db!.executor)).rows[0]!;
  expect(row.expires_at.getTime() - Date.now()).toBeLessThanOrEqual(5 * 60_000);
  expect(row.wizard_options).toMatchObject({ transport: "ssh", footprint: "lightweight" });
  // A full-host code cannot pair a compute node.
  await sql`DELETE FROM compute_node_pair_codes`.execute(db!.executor);
  const full = await (await post("/api/auth/compute-enrollments/pair-codes", { ...wizard, footprint: "full" }, a)).json();
  expect((await post("/api/compute-nodes/enroll/start", { publicKey: key(), footprint: "lightweight", transport: "ssh", pairCode: full.userCode, host })).status).toBe(400);
});

// Fault (WS-15, composite 01f75adb9e): a node start claims the code between the issuer's reuse lookup and its
// refresh, and the refresh hands the claimed code back to the wizard. The fixture runs one session at a
// time, so the interleaving is replayed step by step: lookup → claim → refresh.
it("never refreshes a code that a node claimed or that expired in between", async () => {
  const { post, a } = await setup();
  const { userCode } = await (await post("/api/auth/compute-enrollments/pair-codes", wizard, a)).json();
  const lookedUp = (await sql<{ user_code: string }>`SELECT user_code FROM compute_node_pair_codes
    WHERE owner_id = 'owner_a' AND claimed_at IS NULL`.execute(db!.executor)).rows[0]!.user_code;
  expect(lookedUp).toBe(userCode);
  const start = await post("/api/compute-nodes/enroll/start", { publicKey: generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x, footprint: "lightweight", transport: "ssh", pairCode: userCode, host });
  expect(start.status).toBe(200);
  expect(await refreshWizardPairCode(db!, "owner_a", lookedUp, { ...wizard, browserSidecar: true })).toBeNull();
  const fresh = await (await post("/api/auth/compute-enrollments/pair-codes", wizard, a)).json();
  expect(fresh.userCode).not.toBe(userCode);
  await sql`UPDATE compute_node_pair_codes SET expires_at = now() - interval '1 second' WHERE user_code = ${fresh.userCode}`.execute(db!.executor);
  expect(await refreshWizardPairCode(db!, "owner_a", fresh.userCode, wizard)).toBeNull();
  // Another owner's code is never refreshed either.
  const other = await (await post("/api/auth/compute-enrollments/pair-codes", wizard, { authorization: "Bearer owner-b" })).json();
  expect(await refreshWizardPairCode(db!, "owner_a", other.userCode, wizard)).toBeNull();
});

it("expires wizard codes after 15 minutes and caps open codes per owner", async () => {
  const { post, a } = await setup();
  for (let index = 0; index < WIZARD_PAIR_CODE_MAX_OPEN; index += 1) {
    const code = `AAA${String.fromCharCode(65 + Math.floor(index / 8))}-${"BCDEFGHJ"[index % 8]}AAA`;
    await sql`INSERT INTO compute_node_pair_codes (user_code, owner_id, options, created_at, expires_at)
      VALUES (${code}, 'owner_a', ${JSON.stringify(wizard)}::jsonb, now() - interval '11 minutes', now() + interval '4 minutes')`.execute(db!.executor);
  }
  expect((await post("/api/auth/compute-enrollments/pair-codes", wizard, a)).status).toBe(429);
  await sql`UPDATE compute_node_pair_codes SET expires_at = now() - interval '1 second'`.execute(db!.executor);
  const fresh = await post("/api/auth/compute-enrollments/pair-codes", wizard, a);
  expect(fresh.status).toBe(200);
  const { publicKey } = generateKeyPairSync("ed25519");
  expect((await post("/api/compute-nodes/enroll/start", { publicKey: publicKey.export({ format: "jwk" }).x, footprint: "lightweight", transport: "ssh", pairCode: "AAAA-BAAA", host })).status).toBe(400);
});

// Studio's "Add a computer" shows the platform's command as is (Figma 87.1), from its own negotiated
// route; the plain pair-codes body stays as callers know it. Fault caught: the command pairs the
// machine against app.matrix-os.com while this platform issued the code.
const STUDIO_INSTALL = "/api/auth/compute-enrollments/studio/install-command";
it("issues the whole install command for Studio, pointed at this platform, from the same owner-bound code", async () => {
  const { post, a } = await setup();
  expect((await post(STUDIO_INSTALL, wizard)).status).toBe(401);
  expect((await post(STUDIO_INSTALL, { ...wizard, ownerId: "owner_b" }, a)).status).toBe(400);
  const response = await post(STUDIO_INSTALL, wizard, a);
  expect(response.status).toBe(200);
  const issued = InstallCommandSchema.parse(await response.json());
  // One code per owner: the plain issuer hands out the same code, in its own unchanged body.
  const plain = await (await post("/api/auth/compute-enrollments/pair-codes", wizard, a)).json();
  expect(plain).toEqual({ userCode: issued.userCode, expiresAt: issued.expiresAt });
  expect(issued.sha256).toBe(INSTALLER_SHA);
  expect(issued.command).toBe(`curl -fsSL https://get.matrix-os.com | MATRIX_PLATFORM_URL=https://matrix.example sh -s -- --join --pair ${issued.userCode} --keep-awake-ac`);
});

it("issues no Studio command while the installer's checksum is unknown", async () => {
  ({ db } = await createTestPlatformDb());
  await migrateComputeEnrollment(db.executor);
  await migrateComputeNetwork(db.executor);
  await migrateWizardPairCodes(db.executor);
  const routes = createManagedEnrollmentApp({ db, publicOrigin: "https://matrix.example", canIssue: async () => true,
    humanOwner: async () => "owner_a" });
  const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: "test-only", computeNetworkRoutes: routes });
  activeApp = app;
  const response = await app.request(STUDIO_INSTALL, {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer owner-a" }, body: JSON.stringify(wizard),
  });
  expect(response.status).toBe(503);
  expect(Number((await sql<{ total: string }>`SELECT count(*) AS total FROM compute_node_pair_codes`.execute(db.executor)).rows[0]?.total)).toBe(0);
});
