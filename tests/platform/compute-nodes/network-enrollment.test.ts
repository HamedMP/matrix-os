import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { ComputeNodeEnrollPollResponseSchema, computeNodeSigningMessage } from "@matrix-os/contracts/compute-nodes";
import { createTestPlatformDb, destroyTestPlatformDb } from "../native-platform-db-test-helper.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { createApp } from "../../../packages/platform/src/main.js";
import { stubOrchestrator } from "../proxy-routing-test-utils.js";
import { createManagedEnrollmentApp } from "../../../packages/platform/src/compute-nodes/managed-enrollment-app.js";
import { migrateComputeEnrollment } from "../../../packages/platform/src/compute-nodes/enrollment-migration.js";
import { migrateComputeNetwork } from "../../../packages/platform/src/compute-nodes/network-migration.js";
import { HeadscaleController } from "../../../packages/platform/src/compute-nodes/headscale-controller.js";

let db: PlatformDB | undefined;
let activeApp: ReturnType<typeof createApp> | undefined;
afterEach(async () => {
  await activeApp?.shutdownStore();
  await destroyTestPlatformDb(db);
});
it("delivers a single-use key only after human approval and node signature, then fences removal", async () => {
  ({ db } = await createTestPlatformDb());
  await migrateComputeEnrollment(db.executor);
  await migrateComputeNetwork(db.executor);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const upstream = vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (url.includes("user?")) return Response.json({ users: [] });
    if (url.endsWith("/user")) return Response.json({ user: { id: "17", name: body.name } });
    if (url.endsWith("/policy")) return Response.json({ policy: JSON.stringify({ acls: [{ action: "accept", src: ["autogroup:member"], dst: ["autogroup:self:*"] }] }) });
    if (url.endsWith("/preauthkey")) return Response.json({ preAuthKey: { id: "31", key: "fake-private-marker", user: { id: "17" }, expiration: body.expiration } });
    throw new Error("unexpected fixture request");
  });
  const routes = createManagedEnrollmentApp({ db, loginServer: "https://login.example", publicOrigin: "https://matrix.example",
    controller: new HeadscaleController("https://control.example", "fake-admin", upstream), canIssue: async () => true,
    humanOwner: async request => request.headers.get("authorization") === "Bearer fake-human" ? "test_owner" : null });
  const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: "test-only", computeNetworkRoutes: routes });
  activeApp = app;
  const post = (path: string, data: object, headers: Record<string,string> = {}) => app.request(path, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data),
  });
  const start = await post("/api/compute-nodes/enroll/start", { publicKey: publicKey.export({format:"jwk"}).x,
    footprint: "lightweight", transport: "tailscale", networkMode: "matrix_headscale",
    host: { hostname: "test-node", arch: "arm64", os: "linux", ramBytes: 2e9, diskFreeBytes: 8e9, uid: 1000, agentVersion: "0.1.0", wsl: false } });
  expect(start.status).toBe(200);
  const { userCode, deviceCode } = await start.json();
  const approval = { userCode, networkMode: "matrix_headscale" };
  expect((await post("/api/auth/compute-enrollments/approve", approval)).status).toBe(401);
  const human = { authorization: "Bearer fake-human" };
  const lookup = await post("/api/auth/compute-enrollments/lookup", { userCode }, human);
  expect(lookup.status).toBe(200);
  const details = await lookup.json();
  expect(details).toMatchObject({ networkMode: "matrix_headscale" });
  expect(details).not.toHaveProperty("cpus");
  expect((await post("/api/auth/compute-enrollments/approve", { userCode }, human)).status).toBe(409);
  expect((await post("/api/auth/compute-enrollments/approve", approval, human)).ok).toBe(true);
  const readyResponse = await post("/api/compute-nodes/enroll/poll", { deviceCode });
  const ready = await readyResponse.json();
  expect(ComputeNodeEnrollPollResponseSchema.parse(ready)).toEqual(ready);
  expect(await (await post("/api/compute-nodes/enroll/poll", { deviceCode })).json()).toEqual(ready);
  expect(ready.status).toBe("ready");
  expect(JSON.stringify(ready)).not.toContain("fake-private-marker");
  const path = "/api/compute-nodes/network/key";
  expect((await post(path, {}, human)).status).toBe(403);
  const headers = () => {
    const timestampMs = Date.now(), nonce = randomBytes(16).toString("base64url");
    const bytes = computeNodeSigningMessage({ ownerId: "test_owner", nodeId: ready.nodeId, revision: ready.revision,
      nonce, timestampMs, method: "POST", path, bodySha256: createHash("sha256").update("{}").digest("hex") });
    return { "x-matrix-node-id": ready.nodeId, "x-matrix-node-timestamp": String(timestampMs), "x-matrix-node-nonce": nonce,
      "x-matrix-node-signature": sign(null, Buffer.from(bytes), privateKey).toString("base64url") };
  };
  const proof = headers();
  const first = await post(path, {}, proof);
  expect(first.headers.get("cache-control")).toContain("no-store");
  expect(await first.json()).toMatchObject({ authKey: "fake-private-marker", loginServer: "https://login.example" });
  expect((await post(path, {}, proof)).status).toBe(403);
  const removed = await app.request("/api/auth/compute-nodes/" + ready.nodeId, { method: "DELETE", headers: human, body: JSON.stringify({ confirmName: "test-node" }) });
  expect(removed.ok).toBe(true);
  expect((await post(path, {}, headers())).status).toBe(403);
  expect(upstream.mock.calls.filter(([url]) => url.endsWith("/preauthkey"))).toHaveLength(1);
});
