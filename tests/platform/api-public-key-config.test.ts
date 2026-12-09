import { afterEach, expect, it, vi } from "vitest";
import { createFeatureGate, FLAG_SNAPSHOT_TTL_MS } from "../../packages/gateway/src/public-api/feature-gate.js";
import type { ApiAccessKeys } from "../../packages/platform/src/api-tokens/access-keys.js";
import { insertUserMachine, type PlatformDB } from "../../packages/platform/src/db.js";
import { buildOwnedMachineVerificationToken, buildPlatformVerificationToken } from "../../packages/platform/src/platform-token.js";
import { createPlatformFeatureGate } from "../../packages/platform/src/public-api/feature-gate.js";
import { createPlatformPublicApiRoutes } from "../../packages/platform/src/public-api/routes.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";

let db: PlatformDB | undefined;
afterEach(async () => { if (db) await destroyTestPlatformDb(db); });

it("refreshes the gateway's public-key config with hosted and owned machine proofs", async () => {
  ({ db } = await createTestPlatformDb());
  const platformSecret = "test-host-config-secret";
  const owned = { machineId: "owned-one", handle: "alice", runtimeSlot: "owned-12345678" };
  const provisionedAt = "2026-12-01T00:00:00Z";
  await insertUserMachine(db, {
    machineId: "hosted-one", handle: "alice", runtimeSlot: "primary", clerkUserId: "user_alice", status: "running",
    publicIPv4: "203.0.113.1", serverType: "cpx22", provisionedAt,
  });
  await insertUserMachine(db, {
    ...owned, clerkUserId: "user_alice", status: "running", provisioningClass: "owned", substrate: "owned", runtimeTokenEpoch: 3, provisionedAt,
  });
  const publicConfigBytes = Buffer.from("public config test fixture");
  const signingKey = { export: vi.fn() };
  const keys = { algorithm: "RS256", verificationKey: { export: () => publicConfigBytes }, signingKey } as unknown as ApiAccessKeys;
  const routes = (apiAccessKeys: ApiAccessKeys | null) => createPlatformPublicApiRoutes({
    db: db!, platformSecret, apiAccessKeys, platformJwtSecret: "", legacyContainerRoutingEnabled: false,
    gate: createPlatformFeatureGate({ env: {} }), logRouteError: vi.fn(),
  });
  let platform = routes(null);
  let now = 0;
  const gatewayConfig = (upgradeToken: string) => createFeatureGate({
    env: { NODE_ENV: "production" }, platformInternalUrl: "https://app.example", handle: "alice", upgradeToken,
    fetch: async (url, init) => platform.fetch(new Request(url, init)),
    now: () => now,
  });
  const hosted = gatewayConfig(buildPlatformVerificationToken("alice", platformSecret));
  await hosted.snapshot(); // Gateway was already running when the platform had no signing key.
  platform = routes(keys);
  const config = await platform.request("/internal/containers/alice/feature-flags", {
    headers: { authorization: `Bearer ${buildOwnedMachineVerificationToken(owned, platformSecret, 3)}` },
  });
  expect(config.status).toBe(200);
  expect(await config.json()).toMatchObject({ MATRIX_API_PUBLIC_KEY: publicConfigBytes.toString("base64") });
  now += FLAG_SNAPSHOT_TTL_MS;
  expect(await hosted.apiPublicKey()).toBe(publicConfigBytes.toString("base64"));
  const enrolled = gatewayConfig(buildOwnedMachineVerificationToken(owned, platformSecret, 3));
  expect(await enrolled.apiPublicKey()).toBe(publicConfigBytes.toString("base64"));
  const stale = await platform.request("/internal/containers/alice/feature-flags", {
    headers: { authorization: `Bearer ${buildOwnedMachineVerificationToken(owned, platformSecret, 2)}` },
  });
  expect(stale.status).toBe(401);
  expect(signingKey.export).not.toHaveBeenCalled();
});
