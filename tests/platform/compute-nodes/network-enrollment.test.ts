import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "kysely";
import { afterEach, expect, it, vi } from "vitest";
import { ComputeNodeEnrollPollResponseSchema, ComputeNodeHostGrantSchema, computeNodeSigningMessage } from "@matrix-os/contracts/compute-nodes";
import { createTestPlatformDb, destroyTestPlatformDb } from "../native-platform-db-test-helper.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { createApp } from "../../../packages/platform/src/main.js";
import { stubOrchestrator } from "../proxy-routing-test-utils.js";
import { createManagedEnrollmentApp } from "../../../packages/platform/src/compute-nodes/managed-enrollment-app.js";
import { migrateHostGrants, HOST_GRANTS_MIGRATION } from "../../../packages/platform/src/compute-nodes/host-grants.js";
import { migrateComputeEnrollment } from "../../../packages/platform/src/compute-nodes/enrollment-migration.js";
import { migrateComputeNetwork } from "../../../packages/platform/src/compute-nodes/network-migration.js";
import { HeadscaleController } from "../../../packages/platform/src/compute-nodes/headscale-controller.js";
import { createComputeNetworkRuntime } from "../../../packages/platform/src/compute-nodes/network-runtime.js";
import { migrateWizardPairCodes } from "../../../packages/platform/src/compute-nodes/wizard-pair-codes.js";

let db: PlatformDB | undefined;
let activeApp: ReturnType<typeof createApp> | undefined;
afterEach(async () => {
  await activeApp?.shutdownStore();
  await destroyTestPlatformDb(db);
});
it("serves ordinary enrollment without managed networking installed", async () => {
  ({ db } = await createTestPlatformDb());
  const revisions = sql<{ scope: string; generation: number; fingerprint: string }>`
    SELECT scope, generation, fingerprint FROM platform_schema_revisions ORDER BY scope`;
  const predecessor = (await revisions.execute(db.executor)).rows;
  const origin = "http://127.0.0.1:4782";
  const open = (base: string, environment: string) => createComputeNetworkRuntime({ db: db!,
    env: { MATRIX_COMPUTE_ENROLLMENT_ORIGIN: base, NODE_ENV: environment },
    canIssue: async () => true, backgroundWorkersEnabled: false });
  await expect(open(origin, "production")).rejects.toThrow("Invalid enrollment origin");
  await expect(open("http://node.example", "development")).rejects.toThrow("Invalid enrollment origin");
  const runtime = await open(origin, "development");
  expect(runtime).not.toBeNull();
  try {
    const installed = (await revisions.execute(db.executor)).rows;
    expect(installed.filter(row => !row.scope.startsWith("compute-node-"))).toEqual(predecessor);
    expect(installed.filter(row => row.scope.startsWith("compute-node-"))).toEqual([
      { scope: HOST_GRANTS_MIGRATION.scope, ...HOST_GRANTS_MIGRATION.revision },
      { scope: "compute-node-network", generation: 4, fingerprint: "compute-node-network-node-description-v4" },
      { scope: "compute-node-wizard", generation: 1, fingerprint: "compute-node-wizard-pair-codes-v1" },
    ]);
    const request = {
      publicKey: generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x,
      footprint: "lightweight", transport: "ssh",
      host: { hostname: "test-node", arch: "arm64", os: "linux", ramBytes: 2e9, diskFreeBytes: 8e9,
        uid: 1000, agentVersion: "0.1.0", wsl: false },
    };
    const start = (data: object) => runtime!.routes.request("/api/compute-nodes/enroll/start", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
    });
    const started = await start(request);
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ verificationUri: `${origin}/pair` });
    expect((await start({ ...request, transport: "tailscale", networkMode: "matrix_headscale" })).status).toBe(503);
  } finally {
    await runtime?.shutdown();
  }
});
it("delivers a single-use key only after human approval and node signature, then fences removal", async () => {
  ({ db } = await createTestPlatformDb());
  await migrateComputeEnrollment(db.executor);
  await migrateHostGrants(db.executor);
  await migrateComputeNetwork(db.executor);
  await migrateWizardPairCodes(db.executor);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const upstream = vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (url.includes("user?")) return Response.json({ users: [] });
    if (url.endsWith("/user")) return Response.json({ user: { id: "17", name: body.name } });
    if (url.endsWith("/policy")) return Response.json({ policy: JSON.stringify({ acls: [{ action: "accept", src: ["autogroup:member"], dst: ["autogroup:self:*"] }] }) });
    if (url.endsWith("/preauthkey")) return Response.json({ preAuthKey: { id: "31", key: "fake-private-marker", user: { id: "17" }, expiration: body.expiration } });
    throw new Error("unexpected fixture request");
  });
  const wireReplies: unknown[] = JSON.parse(await readFile(new URL("../../../crates/matrix-node/tests/fixtures/enroll-poll-responses.json", import.meta.url), "utf8"));
  const managedReply = wireReplies.map(reply => ComputeNodeEnrollPollResponseSchema.parse(reply))
    .find(reply => reply.status === "ready" && reply.tailscaleLoginServer);
  if (managedReply?.status !== "ready" || !managedReply.tailscaleLoginServer) throw new Error("Missing Rust managed-ready fixture");
  const loginServer = managedReply.tailscaleLoginServer;
  const verifyTransport = vi.fn(async () => "checking" as "checking" | "verified");
  const makeRoutes = () => createManagedEnrollmentApp({ db: db!, publicOrigin: "https://matrix.example", verifyTransport,
    managed: { controller: new HeadscaleController("https://control.example", "fake-admin", upstream), loginServer },
    canIssue: async () => true,
    humanOwner: async request => {
      const auth = request.headers.get("authorization");
      return auth === "Bearer fake-human" ? "test_owner" : auth === "Bearer fake-other" ? "other_owner" : null;
    } });
  const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: "test-only", computeNetworkRoutes: makeRoutes() });
  activeApp = app;
  const post = (path: string, data: object, headers: Record<string,string> = {}) => app.request(path, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data),
  });
  const human = { authorization: "Bearer fake-human" };
  const other = { authorization: "Bearer fake-other" };
  const startBody = { publicKey: publicKey.export({format:"jwk"}).x,
    footprint: "lightweight", transport: "tailscale",
    host: { hostname: "test-node", arch: "arm64", os: "linux", ramBytes: 2e9, diskFreeBytes: 8e9, uid: 1000, agentVersion: "0.1.0", wsl: false } };
  const start = await post("/api/compute-nodes/enroll/start", startBody);
  expect(start.status).toBe(200);
  const { userCode, deviceCode } = await start.json();
  const approval = { userCode, networkMode: "matrix_headscale" };
  const studioCode = (code: string) => code.replace("-", "").replace(/^(.{4})(.{4})$/, "$1-$2");
  const studioLookup = { userCode: studioCode(userCode), includeNetworkOffer: true };
  const studio = "/api/auth/compute-enrollments/studio";
  expect(await (await post(`${studio}/lookup`, studioLookup, human)).json()).toMatchObject({ networkMode: "matrix_headscale" });
  expect(await (await post(`${studio}/lookup`, { userCode: studioLookup.userCode }, human)).json()).not.toHaveProperty("networkMode");
  expect((await post("/api/auth/compute-enrollments/approve", approval)).status).toBe(401);
  const lookup = await post("/api/auth/compute-enrollments/lookup", { userCode }, human);
  expect(lookup.status).toBe(200);
  const details = await lookup.json();
  expect(details).toMatchObject({ networkMode: "matrix_headscale" });
  expect(details).not.toHaveProperty("cpus");
  // The released node declares the transport. The owner chooses the managed network at approval.
  const secondKey = () => generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x;
  const ordinary = await (await post("/api/compute-nodes/enroll/start", { ...startBody, publicKey: secondKey() })).json();
  expect((await post("/api/auth/compute-enrollments/approve", { userCode: ordinary.userCode }, human)).ok).toBe(true);
  const ownTailnet = await (await post("/api/compute-nodes/enroll/poll", { deviceCode: ordinary.deviceCode })).json();
  expect(ownTailnet.status).toBe("ready");
  expect(ownTailnet).not.toHaveProperty("tailscaleLoginServer");
  expect((await sql`SELECT node_id FROM compute_network_approvals`.execute(db!.executor)).rows).toHaveLength(0);
  // A node explicitly requiring managed networking cannot be approved as ordinary.
  const required = await (await post("/api/compute-nodes/enroll/start", { ...startBody, publicKey: secondKey(), networkMode: "matrix_headscale" })).json();
  expect((await post("/api/auth/compute-enrollments/approve", { userCode: required.userCode }, human)).status).toBe(409);
  expect((await post(`${studio}/decide`, { userCode: studioCode(required.userCode), decision: "approve" }, human)).status).toBe(409);
  expect((await post(`${studio}/decide`, { userCode: studioCode(required.userCode), decision: "deny", networkMode: "matrix_headscale" }, human)).status).toBe(400);
  expect((await post(`${studio}/decide`, { userCode: studioCode(required.userCode), decision: "approve", networkMode: "matrix_headscale" }, human)).status).toBe(200);
  expect(await (await post("/api/compute-nodes/enroll/poll", { deviceCode: required.deviceCode })).json()).toMatchObject({ status: "ready", tailscaleLoginServer: loginServer });
  expect((await post("/api/auth/compute-enrollments/approve", approval, human)).ok).toBe(true);
  const readyResponse = await post("/api/compute-nodes/enroll/poll", { deviceCode });
  const ready = await readyResponse.json();
  expect(ComputeNodeEnrollPollResponseSchema.parse(ready)).toEqual(ready);
  expect(ready).toEqual({ ...managedReply, nodeId: ready.nodeId, ownerId: "test_owner", displayName: "test-node" });
  expect(await (await post("/api/compute-nodes/enroll/poll", { deviceCode })).json()).toEqual(ready);
  expect(ready.status).toBe("ready");
  expect(JSON.stringify(ready)).not.toContain("fake-private-marker");
  const path = "/api/compute-nodes/network/key";
  expect((await post(path, {}, human)).status).toBe(403);
  const headers = (signedPath = path, payload = "{}", timestampMs = Date.now()) => {
    const nonce = randomBytes(16).toString("base64url");
    const bytes = computeNodeSigningMessage({ ownerId: "test_owner", nodeId: ready.nodeId, revision: ready.revision,
      nonce, timestampMs, method: "POST", path: signedPath, bodySha256: createHash("sha256").update(payload).digest("hex") });
    return { "x-matrix-node-id": ready.nodeId, "x-matrix-node-timestamp": String(timestampMs), "x-matrix-node-nonce": nonce,
      "x-matrix-node-signature": sign(null, Buffer.from(bytes), privateKey).toString("base64url") };
  };
  const hostRequest = "/api/compute-nodes/host/request";
  const hostGrant = "/api/compute-nodes/host/grant";
  const hostApproval = "/api/auth/compute-nodes/" + ready.nodeId + "/host";
  const profile = { profile: "full" };
  const submitProof = headers(hostRequest, JSON.stringify(profile));
  expect((await post(hostRequest, profile, human)).status).toBe(403);
  const pendingHost = await post(hostRequest, profile, submitProof);
  expect(await pendingHost.json()).toMatchObject({ status: "pending", approvalPath: "/connect?host=1&node=" + ready.nodeId });
  expect((await post(hostRequest, profile, submitProof)).status).toBe(403);
  expect((await post(hostGrant, {}, headers(hostGrant))).status).toBe(403);
  expect((await app.request(hostApproval, { headers: other })).status).toBe(404);
  const request = await (await app.request(hostApproval, { headers: human })).json();
  expect(request).toMatchObject({ name: "test-node", status: "pending", revision: ready.revision, pairedAt: expect.any(String) });
  const approve = { revision: request.revision, hostEpoch: request.hostEpoch };
  expect((await post(hostApproval, approve, other)).status).toBe(404);
  const approvals = await Promise.all([post(hostApproval, approve, human), post(hostApproval, approve, human)]);
  expect(approvals.map(reply => reply.status)).toEqual([200, 200]);
  const grant = await (await post(hostGrant, {}, headers(hostGrant))).json();
  expect(ComputeNodeHostGrantSchema.parse(grant)).toEqual(grant);
  expect(grant).toEqual({ status: "granted", machineId: ready.nodeId, runtimeSlot: expect.stringMatching(/^owned-[0-9a-f]{8}$/), hostEpoch: request.hostEpoch });
  expect(await (await post(hostRequest, profile, headers(hostRequest, JSON.stringify(profile)))).json()).toEqual(grant);
  const proof = headers();
  const first = await post(path, {}, proof);
  expect(first.headers.get("cache-control")).toContain("no-store");
  expect(await first.json()).toMatchObject({ authKey: "fake-private-marker", loginServer });
  expect((await post(path, {}, proof)).status).toBe(403);
  const beatPath = "/api/compute-nodes/heartbeat";
  const fixture = JSON.parse(await readFile(new URL("../../../crates/matrix-node/tests/fixtures/heartbeat-request.json", import.meta.url), "utf8"));
  // The actual node acknowledges the grant before it has a gateway connection.
  const grantReport = { runtimeSlot: grant.runtimeSlot, hostEpoch: grant.hostEpoch, state: "granted" };
  const ack = { ...fixture, host: grantReport };
  const acknowledge = () => post(beatPath, ack, headers(beatPath, JSON.stringify(ack)));
  const unfencedReady = { ...fixture, host: { ...grantReport, state: "ready" } };
  expect((await post(beatPath, unfencedReady, headers(beatPath, JSON.stringify(unfencedReady)))).status).toBe(400);
  expect((await acknowledge()).status).toBe(200);
  expect(await (await app.request(hostApproval, { headers: human })).json()).toMatchObject({ state: "granted", connectionEpoch: null });
  await sql`UPDATE compute_nodes SET last_seen_at=NULL WHERE id=${ready.nodeId}`.execute(db.executor);
  fixture.host = { runtimeSlot: grant.runtimeSlot, hostEpoch: grant.hostEpoch, connectionEpoch: 2, state: "ready" };
  const encoded = JSON.stringify(fixture);
  const at = Date.now();
  const signedBeat = headers(beatPath, encoded, at);
  expect((await post(beatPath, fixture, human)).status).toBe(403);
  const skew = await post(beatPath, fixture, headers(beatPath, encoded, at - 600_000));
  expect(skew.status).toBe(403);
  expect(await skew.json()).toMatchObject({ error: "clock_skew", serverTimeMs: expect.any(Number) });
  const beat = await post(beatPath, fixture, signedBeat);
  expect(await beat.json()).toEqual({ status: "ok", displayName: "test-node" });
  expect((await post(beatPath, fixture, signedBeat)).status).toBe(403);
  expect(await (await app.request(hostApproval, { headers: human })).json()).toMatchObject({ state: "ready", connectionEpoch: 2 });
  const older = { ...fixture, agentVersion: "0.0.1" };
  expect((await post(beatPath, older, headers(beatPath, JSON.stringify(older), at - 1000))).status).toBe(429);
  const snapshot = await sql<{ agent_version: string; last_seen_at: Date; capacity: unknown }>`
    SELECT agent_version, last_seen_at, capacity FROM compute_nodes WHERE id=${ready.nodeId}
  `.execute(db.executor);
  expect(snapshot.rows[0]).toMatchObject({ agent_version: fixture.agentVersion, capacity: fixture.capacity });
  expect(snapshot.rows[0]?.last_seen_at).toBeInstanceOf(Date);
  const ownerList = (headers: Record<string, string>) => app.request("/api/auth/compute-nodes", { headers });
  expect(await (await ownerList(human)).json()).toMatchObject({ nodes: expect.arrayContaining([expect.objectContaining({
    id: ready.nodeId, displayName: "test-node", capacity: fixture.capacity, agentVersion: fixture.agentVersion,
  })]) });
  expect(await (await ownerList(other)).json()).toEqual({ nodes: [] });
  const readiness = (headers: Record<string, string>) => app.request("/api/auth/compute-nodes/" + ready.nodeId + "/readiness", { headers });
  expect((await readiness(other)).status).toBe(404);
  const checks = await (await readiness(human)).json();
  expect(checks.nodeId).toBe(ready.nodeId);
  expect(checks.checks).toEqual(expect.arrayContaining([
    // The Rust fixture reports local Tailscale state, without a peer round trip.
    expect.objectContaining({ id: "transport", state: "running" }),
    expect.objectContaining({ id: "capacity", state: "ok" }),
    expect.objectContaining({ id: "identity", state: "ok" }),
    expect.objectContaining({ id: "engine", state: "ok", detail: "herdr-core 0.1.23" }),
    // It also reports a battery and an inactive lid inhibitor.
    expect.objectContaining({ id: "power", state: "failed" }),
  ]));
  expect(verifyTransport).toHaveBeenCalledTimes(1);
  verifyTransport.mockResolvedValue("verified");
  const readinessHost = makeRoutes();
  const studioRead = () => readinessHost.request("/api/auth/compute-nodes/studio/" + ready.nodeId + "/readiness", { headers: human });
  expect((await (await studioRead()).json()).checks).toContainEqual(expect.objectContaining({ id: "transport", state: "ok" }));
  await sql`UPDATE compute_nodes SET last_seen_at=now() - interval '4 minutes' WHERE id=${ready.nodeId}`.execute(db.executor);
  expect((await (await studioRead()).json()).checks).toContainEqual(expect.objectContaining({ id: "engine", state: "pending" }));
  expect(verifyTransport).toHaveBeenCalledTimes(2);
  const incompatible = { ...fixture, engineVersion: '0.0.1' };
  expect((await post(beatPath, incompatible, headers(beatPath, JSON.stringify(incompatible)))).status).toBe(200);
  expect((await (await studioRead()).json()).checks).toContainEqual(expect.objectContaining({ id: "engine", state: "failed" }));
  await sql`UPDATE compute_nodes SET last_seen_at=NULL WHERE id=${ready.nodeId}`.execute(db.executor);
  const { engineVersion: _version, ...legacyBeat } = fixture;
  expect((await post(beatPath, legacyBeat, headers(beatPath, JSON.stringify(legacyBeat)))).status).toBe(200);
  expect((await (await studioRead()).json()).checks).toContainEqual(expect.objectContaining({ id: "engine", state: "running" }));
  const hostPage = await app.request("/connect?host=1&node=" + ready.nodeId);
  expect(hostPage.status).toBe(200);
  expect(hostPage.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(await hostPage.text()).toContain(hostApproval);
  const withdraw = (who: Record<string, string>, fields = approve) => app.request(hostApproval, {
    method: "DELETE", headers: { ...who, "content-type": "application/json" }, body: JSON.stringify(fields),
  });
  const heartbeat = async (connectionEpoch: number, state: string) => {
    await sql`UPDATE compute_nodes SET last_seen_at=NULL WHERE id=${ready.nodeId}`.execute(db!.executor);
    const body = { ...fixture, host: { ...fixture.host, connectionEpoch, state } };
    return post(beatPath, body, headers(beatPath, JSON.stringify(body)));
  };
  expect(await (await heartbeat(1, "off")).json()).toEqual({ status: "ok", displayName: "test-node" });
  expect(await (await app.request(hostApproval, { headers: human })).json()).toMatchObject({ state: "ready", connectionEpoch: 2 });
  await sql`UPDATE compute_nodes SET last_seen_at=NULL WHERE id=${ready.nodeId}`.execute(db.executor);
  expect((await acknowledge()).status).toBe(200);
  expect(await (await app.request(hostApproval, { headers: human })).json()).toMatchObject({ state: "ready", connectionEpoch: 2 });
  const decline = (fields: object) => app.request(hostApproval, {
    method: "DELETE", headers: { ...human, "content-type": "application/json" },
    body: JSON.stringify({ ...fields, onlyIfPending: true }),
  });
  expect((await decline(approve)).status).toBe(404);
  expect(await (await post(hostGrant, {}, headers(hostGrant))).json()).toEqual(grant);
  expect((await withdraw(other)).status).toBe(404);
  expect((await withdraw(human, { ...approve, hostEpoch: grant.hostEpoch + 1 })).status).toBe(404);
  expect((await withdraw(human)).status).toBe(200);
  expect((await post(hostGrant, {}, headers(hostGrant))).status).toBe(403);
  expect(await (await heartbeat(3, "ready")).json()).toMatchObject({ host: "withdrawn" });
  expect((await post(hostRequest, profile, headers(hostRequest, JSON.stringify(profile)))).ok).toBe(true);
  expect((await post(hostApproval, approve, human)).status).toBe(404);
  const next = await (await app.request(hostApproval, { headers: human })).json();
  expect(next.hostEpoch).toBe(grant.hostEpoch + 1);
  expect((await decline({ hostEpoch: next.hostEpoch, revision: next.revision })).ok).toBe(true);
  expect((await app.request(hostApproval, { headers: human })).status).toBe(404);
  expect((await post(hostRequest, profile, headers(hostRequest, JSON.stringify(profile)))).ok).toBe(true);
  const reapproved = await post(hostApproval, { hostEpoch: next.hostEpoch + 1, revision: next.revision }, human);
  expect((await reapproved.json()).runtimeSlot).not.toBe(grant.runtimeSlot);
  verifyTransport.mockImplementationOnce(async () => {
    const removed = await app.request("/api/auth/compute-nodes/" + ready.nodeId, { method: "DELETE", headers: human, body: JSON.stringify({ confirmName: "test-node" }) });
    expect(removed.ok).toBe(true);
    return 'verified';
  });
  // The platform completed authentication while the owner removed this node.
  expect((await studioRead()).status).toBe(404);
  expect((await post(path, {}, headers())).status).toBe(403);
  const revoked = await post(beatPath, fixture, headers(beatPath, encoded));
  expect(revoked.status).toBe(403);
  expect((await post(hostGrant, {}, headers(hostGrant))).status).toBe(403);
  expect((await app.request(hostApproval, { headers: human })).status).toBe(404);
  expect(await revoked.json()).toEqual({ error: "revoked" });
  expect(upstream.mock.calls.filter(([url]) => url.endsWith("/preauthkey"))).toHaveLength(1);
});
