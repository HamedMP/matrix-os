import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insertContainer, insertUserMachine, type PlatformDB } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { issueSyncJwt, verifySyncJwt, type UserSessionProvenance } from "../../packages/platform/src/sync-jwt.js";
import { createTestPlatformDb } from "./native-platform-db-test-helper.js";
import { JWT_SECRET, cleanupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

const seconds = () => Math.floor(Date.now() / 1000);

describe("tokens issued from another token", () => {
  let db: PlatformDB;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    process.env.PLATFORM_JWT_SECRET = JWT_SECRET;
    ({ db } = await createTestPlatformDb());
    await insertUserMachine(db, {
      machineId: "9f05824c-8d0a-4d83-9cb4-b312d43ff701", clerkUserId: "user_alice", handle: "alice",
      runtimeSlot: "primary", status: "running", hetznerServerId: 701, publicIPv4: "203.0.113.71",
      imageVersion: "matrix-os-host-dev", provisionedAt: "2026-05-06T00:00:00.000Z",
    });
    app = createApp({
      db, orchestrator: stubOrchestrator(), platformSecret: "platform-secret-123",
      clerkAuth: createClerkAuth({
        verifyToken: async (token) => {
          if (token !== "clerk-session") throw new Error("not a Clerk session");
          return { sub: "user_alice" };
        },
      }),
    });
  });

  afterEach(async () => {
    await cleanupProxyRoutingTest(db);
  });

  const signIn = (expiresInSec: number, sessionProvenance?: UserSessionProvenance, now?: number) => issueSyncJwt({
    secret: JWT_SECRET, clerkUserId: "user_alice", handle: "alice", runtimeSlot: "primary",
    gatewayUrl: "https://app.matrix-os.com", expiresInSec, sessionProvenance, now,
  });
  const connectionToken = (bearer: string, path = "/api/auth/ws-token") =>
    app.request(path, { headers: { host: "app.matrix-os.com", authorization: `Bearer ${bearer}` } });

  it.each(["clerk-device", "clerk-browser", undefined] as const)(
    "ends a connection token with its sign-in (%s), on both routes", async (provenance) => {
      const session = await signIn(90, provenance);
      for (const path of ["/api/auth/ws-token", "/vm/alice/api/auth/ws-token"]) {
        const response = await connectionToken(session.token, path);
        expect(response.status).toBe(200);
        const body = await response.json() as { token: string; expiresAt: number };
        const claims = await verifySyncJwt(body.token, { secret: JWT_SECRET });
        expect(claims.exp).toBeLessThanOrEqual(session.claims.exp);
        expect(body.expiresAt).toBe(claims.exp * 1000);
        // A connection token must not gain the authority to approve sensitive actions.
        expect(claims.session_provenance).toBeUndefined();
      }
    });

  it("never extends a connection token by asking with the last one", async () => {
    const session = await signIn(60, "clerk-device");
    let bearer = session.token;
    for (let i = 0; i < 3; i++) {
      const body = await (await connectionToken(bearer)).json() as { token: string };
      bearer = body.token;
    }
    expect((await verifySyncJwt(bearer, { secret: JWT_SECRET })).exp).toBeLessThanOrEqual(session.claims.exp);
  });

  it("refuses a connection token for a sign-in that ended within the clock tolerance", async () => {
    const ended = await signIn(60, "clerk-device", seconds() - 70);
    const response = await connectionToken(ended.token);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });

  it("keeps five minutes for a long sign-in and for a Clerk session", async () => {
    for (const bearer of [(await signIn(3600, "clerk-device")).token, "clerk-session"]) {
      const body = await (await connectionToken(bearer)).json() as { token: string };
      const left = (await verifySyncJwt(body.token, { secret: JWT_SECRET })).exp - seconds();
      expect(left).toBeGreaterThan(290);
      expect(left).toBeLessThanOrEqual(300);
    }
  });

  it.each([["a VPS", false], ["a container", true]] as const)("never renews an ended sign-in on the code domain (%s)", async (_name, container) => {
    if (container) {
      process.env.MATRIX_LEGACY_CONTAINER_ROUTING_ENABLED = "true";
      await insertContainer(db, { handle: "alice", clerkUserId: "user_alice", port: 5001, shellPort: 6001, status: "running" });
    }
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("editor", { status: 200 }));
    const ended = await signIn(60, "clerk-device", seconds() - 70);
    const response = await app.request("/", { headers: { host: "code.matrix-os.com", cookie: `matrix_code_session=${ended.token}` } });
    expect(response.headers.get("set-cookie") ?? "").not.toMatch(/matrix_code_session=[^;]/);
  });

  it.each(["clerk-device", undefined] as const)("ends a code session with the token it came from (%s)", async (provenance) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("editor", { status: 200 }));
    const session = await signIn(120, provenance);
    const response = await app.request("/", { headers: { host: "code.matrix-os.com", authorization: `Bearer ${session.token}` } });
    const cookie = /matrix_code_session=([^;,]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1];
    expect(cookie).toBeTruthy();
    const claims = await verifySyncJwt(decodeURIComponent(cookie!), { secret: JWT_SECRET });
    expect(claims.exp).toBeLessThanOrEqual(session.claims.exp);
  });
});
