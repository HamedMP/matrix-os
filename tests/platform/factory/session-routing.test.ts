/**
 * Session routing to a factory computer (spec 2730 D1): the platform presents
 * that machine's own runtime token and keys the user proof with it, so the
 * owner can open the computer (for example to log its employee in).
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type PlatformDB, insertUserMachine } from "../../../packages/platform/src/db.js";
import { createApp } from "../../../packages/platform/src/main.js";
import { createClerkAuth } from "../../../packages/platform/src/clerk-auth.js";
import { buildFactoryMachineSecrets } from "../../../packages/platform/src/factory/isolation.js";
import { buildPlatformVerificationToken } from "../../../packages/platform/src/platform-token.js";
import { buildPlatformWebSocketUpgradeHeaders } from "../../../packages/platform/src/session-routing-websocket.js";
import { createTestPlatformDb } from "../native-platform-db-test-helper.js";
import { JWT_SECRET, cleanupProxyRoutingTest, stubOrchestrator } from "../proxy-routing-test-utils.js";

const SECRET = "platform-secret-123";
const FACTORY = { machineId: "9f05824c-8d0a-4d83-9cb4-b312d43ff273", handle: "alice", runtimeSlot: "f-ada" };

describe("session routing to a factory computer", () => {
  let db: PlatformDB;
  beforeEach(async () => {
    process.env.PLATFORM_JWT_SECRET = JWT_SECRET;
    ({ db } = await createTestPlatformDb());
    await insertUserMachine(db, {
      machineId: "9f05824c-8d0a-4d83-9cb4-b312d43ff270", clerkUserId: "user_alice", handle: "alice", runtimeSlot: "primary", status: "running",
      hetznerServerId: 123470, publicIPv4: "203.0.113.30", imageVersion: "matrix-os-host-2026.11.01-1", provisionedAt: "2026-11-01T10:00:00.000Z",
    });
    await insertUserMachine(db, {
      ...FACTORY, clerkUserId: "user_alice", status: "running", provisioningClass: "factory",
      hetznerServerId: 123473, publicIPv4: "203.0.113.33", imageVersion: "matrix-os-host-2026.11.01-1", provisionedAt: "2026-11-01T11:00:00.000Z",
    } as never);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupProxyRoutingTest(db);
  });

  // Fault detected: the platform signed with the handle token, which a factory computer's gateway does not hold, so opening it failed.
  it("presents the factory computer's runtime token and a user proof keyed by it", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok", { status: 200 }));
    const app = createApp({
      db, orchestrator: stubOrchestrator(), platformSecret: SECRET,
      clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: "user_alice" }) }),
    });
    const res = await app.request("/api/ping?runtime=f-ada", { headers: { host: "app.matrix-os.com", authorization: "Bearer clerk-session" } });
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("203.0.113.33");
    const headers = init?.headers as Headers;
    const runtimeToken = buildFactoryMachineSecrets(FACTORY, SECRET, 1).runtimeToken;
    expect(headers.get("authorization")).toBe(`Bearer ${runtimeToken}`);
    expect(headers.get("authorization")).not.toBe(`Bearer ${buildPlatformVerificationToken("alice", SECRET)}`);
    expect(headers.get("x-platform-verified")).toBe(createHmac("sha256", runtimeToken).update("user_alice").digest("hex"));
  });

  // Fault detected: a factory row in user_machines made every lookup of the owner's machines fail with a 500.
  it("keeps routing the owner to the main computer by default while a factory computer exists", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok", { status: 200 }));
    const app = createApp({
      db, orchestrator: stubOrchestrator(), platformSecret: SECRET,
      clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: "user_alice" }) }),
    });
    const res = await app.request("/api/ping", { headers: { host: "app.matrix-os.com", authorization: "Bearer clerk-session" } });
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("203.0.113.30");
    expect((init?.headers as Headers).get("authorization")).toBe(`Bearer ${buildPlatformVerificationToken("alice", SECRET)}`);
  });

  it("signs WebSocket upgrades with the given machine token", () => {
    const headers = buildPlatformWebSocketUpgradeHeaders({
      incomingHeaders: {}, externalHost: "app.matrix-os.com", handle: "alice", userId: "user_alice", platformSecret: SECRET,
      includePlatformProof: true, isCodeDomain: false, upstreamToken: "machine-token",
    });
    expect(headers).toContain("authorization: Bearer machine-token");
    expect(headers).toContain(`x-platform-verified: ${createHmac("sha256", "machine-token").update("user_alice").digest("hex")}`);
  });
});
