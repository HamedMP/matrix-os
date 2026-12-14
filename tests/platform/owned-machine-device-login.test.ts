import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthRoutes } from "../../packages/platform/src/auth-routes.js";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { insertUserMachine, type PlatformDB } from "../../packages/platform/src/db.js";
import { verifySyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./native-platform-db-test-helper.js";

const JWT_SECRET = "test-secret-at-least-32-characters-long";

describe("matrix login to an owned computer (spec 2707 G1)", () => {
  let db: PlatformDB;
  beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  const OWNED_SLOT = "owned-0a1b2c3d";

  async function approveOwnedSlot(lastSeenAt: string) {
    await insertUserMachine(db, {
      machineId: "4f7c2d1e-5a6b-4c3d-8e9f-0a1b2c3d4e5f",
      clerkUserId: "user_bob",
      handle: "bob",
      runtimeSlot: OWNED_SLOT,
      provisioningClass: "owned",
      substrate: "owned",
      status: "running",
      privateAddress: "0123456789abcdef.m.example.net",
      lastSeenAt,
      provisionedAt: new Date().toISOString(),
    });
    const authApp = createAuthRoutes({
      db,
      clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: "user_bob" }) }),
      jwtSecret: JWT_SECRET,
      platformUrl: "https://app.matrix-os.com",
      gatewayUrlForHandle: (handle) => `https://app.matrix-os.com/vm/${handle}`,
      ignoreLegacyContainers: true,
    });
    const code = await authApp.request("/api/auth/device/code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "matrixos-cli" }),
    }).then((response) => response.json());
    const approvalPage = await authApp.request(`/auth/device?user_code=${code.userCode}`);
    const csrf = (approvalPage.headers.get("set-cookie") ?? "").match(/device_csrf=([^;]+)/)?.[1];
    const approval = await authApp.request("/auth/device/approve", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: "Bearer clerk-bob",
        cookie: `device_csrf=${csrf}`,
      },
      body: new URLSearchParams({ userCode: code.userCode, csrf: csrf ?? "", runtimeSlot: OWNED_SLOT }).toString(),
    });
    return { authApp, code, approval };
  }

  it("issues a CLI token bound to an online owned computer chosen at approval", async () => {
    const { authApp, code, approval } = await approveOwnedSlot(new Date().toISOString());
    expect(approval.status).toBe(200);
    const tokenResponse = await authApp.request("/api/auth/device/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceCode: code.deviceCode, clientId: "matrixos-cli" }),
    });
    expect(tokenResponse.status).toBe(200);
    const tokenBody = await tokenResponse.json();
    expect(tokenBody).toMatchObject({ handle: "bob", runtimeSlot: OWNED_SLOT });
    await expect(verifySyncJwt(tokenBody.accessToken, { secret: JWT_SECRET })).resolves.toMatchObject({
      sub: "user_bob",
      handle: "bob",
      runtime_slot: OWNED_SLOT,
    });
  });

  it("refuses to bind a CLI token to an owned computer that is offline", async () => {
    const { approval } = await approveOwnedSlot("2026-01-01T00:00:00.000Z");
    expect(approval.status).toBe(404);
    await expect(approval.json()).resolves.toEqual({ error: "computer_unavailable" });
  });
});
