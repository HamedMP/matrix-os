import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import {
  type PlatformDB,
  insertContainer,
  insertUserMachine,
} from "../../packages/platform/src/db.js";
import { createOrchestrator } from "../../packages/platform/src/orchestrator.js";
import { createApp } from "../../packages/platform/src/main.js";
import { createAuthRoutes } from "../../packages/platform/src/auth-routes.js";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { createDeviceFlow } from "../../packages/platform/src/device-flow.js";
import { issueSyncJwt, verifySyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { desktopFonts, desktopPalette } from "@matrix-os/brand/tokens";
import { createHmac } from "node:crypto";

const JWT_SECRET = "test-secret-at-least-32-characters-long";

function createMockDocker() {
  const ctr = {
    id: "mock-ctr-id",
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  return {
    docker: {
      listNetworks: vi.fn().mockResolvedValue([{ Name: "matrixos-net" }]),
      createNetwork: vi.fn().mockResolvedValue({}),
      createContainer: vi.fn().mockResolvedValue(ctr),
      getContainer: vi.fn().mockReturnValue(ctr),
      pull: vi.fn().mockResolvedValue(undefined),
    },
  };
}

describe("device routes", () => {
  let db: PlatformDB;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    process.env.PLATFORM_JWT_SECRET = JWT_SECRET;
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_device_routes";

    const { docker } = createMockDocker();
    const orchestrator = createOrchestrator({ db, docker: docker as any });

    await insertContainer(db, {
      handle: "alice",
      clerkUserId: "user_alice",
      port: 5001,
      shellPort: 6001,
      status: "running",
    });

    const clerkAuth = createClerkAuth({
      verifyToken: async (token) => {
        if (token === "clerk-alice") return { sub: "user_alice" };
        if (token === "clerk-bob") return { sub: "user_bob" };
        throw new Error("invalid clerk token");
      },
    });

    app = createApp({ db, orchestrator, clerkAuth });
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
    delete process.env.PLATFORM_JWT_SECRET;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    delete process.env.PLATFORM_PUBLIC_URL;
    delete process.env.NEXT_PUBLIC_MATRIX_APP_URL;
  });

  describe("POST /api/auth/device/code", () => {
    it("returns deviceCode, userCode, verificationUri, expiresIn, interval", async () => {
      const res = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "matrixos-cli" }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        deviceCode: expect.any(String),
        userCode: expect.stringMatching(/^[A-Z]{4}-[A-Z]{4}$/),
        verificationUri: expect.stringContaining("/auth/device?user_code="),
        expiresIn: 2700,
        interval: 5,
      });
    });

    it("no longer signs a native callback for the retired macOS client", async () => {
      const res = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "matrix-os-macos",
          redirectUri: "matrixos://auth?status=approved",
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      const verificationUri = new URL(body.verificationUri);
      expect(verificationUri.searchParams.has("redirect_uri")).toBe(false);
      expect(verificationUri.searchParams.has("redirect_sig")).toBe(false);
    });

    it("includes a signed canonical native callback for the Electron desktop client", async () => {
      const res = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "matrix-os-desktop",
          redirectUri: "matrixos://auth?status=approved",
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      const verificationUri = new URL(body.verificationUri);
      expect(verificationUri.searchParams.get("redirect_uri")).toBe(
        "matrixos://auth?status=approved",
      );
      expect(verificationUri.searchParams.get("redirect_sig")).toEqual(expect.any(String));
    });

    it("keeps the legacy app-owned scheme signable for trusted desktop clients", async () => {
      const res = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "matrix-os-desktop",
          redirectUri: "matrix-os://device-auth",
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      const verificationUri = new URL(body.verificationUri);
      expect(verificationUri.searchParams.get("redirect_uri")).toBe(
        "matrix-os://device-auth",
      );
      expect(verificationUri.searchParams.get("redirect_sig")).toEqual(expect.any(String));
    });

    it("signs the Canary desktop callback so both desktop apps can sign in side by side", async () => {
      const res = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "matrix-os-desktop",
          redirectUri: "matrixos-canary://auth?status=approved",
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      const verificationUri = new URL(body.verificationUri);
      expect(verificationUri.searchParams.get("redirect_uri")).toBe(
        "matrixos-canary://auth?status=approved",
      );
      expect(verificationUri.searchParams.get("redirect_sig")).toEqual(expect.any(String));
    });

    it("rejects Canary scheme callbacks outside the auth host", async () => {
      const res = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "matrix-os-desktop",
          redirectUri: "matrixos-canary://settings?status=approved",
        }),
      });

      expect(res.status).toBe(200);
      const verificationUri = new URL((await res.json()).verificationUri);
      expect(verificationUri.searchParams.has("redirect_uri")).toBe(false);
      expect(verificationUri.searchParams.has("redirect_sig")).toBe(false);
    });

    it("rejects arbitrary legacy scheme callbacks even for trusted desktop clients", async () => {
      const res = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "matrix-os-desktop",
          redirectUri: "matrix-os://settings?status=approved",
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      const verificationUri = new URL(body.verificationUri);
      expect(verificationUri.searchParams.has("redirect_uri")).toBe(false);
      expect(verificationUri.searchParams.has("redirect_sig")).toBe(false);
    });

    it("uses the app shell origin for macOS approval even when platform API origin differs", async () => {
      process.env.PLATFORM_PUBLIC_URL = "https://api.matrix-os.com";
      process.env.NEXT_PUBLIC_MATRIX_APP_URL = "https://app.matrix-os.com";
      const { docker } = createMockDocker();
      const routedApp = createApp({
        db,
        orchestrator: createOrchestrator({ db, docker: docker as any }),
        clerkAuth: createClerkAuth({
          verifyToken: async () => ({ sub: "user_alice" }),
        }),
      });

      const res = await routedApp.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "matrix-os-desktop",
          redirectUri: "matrixos://auth?status=approved",
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      const verificationUri = new URL(body.verificationUri);
      expect(verificationUri.origin).toBe("https://app.matrix-os.com");
      expect(verificationUri.pathname).toBe("/auth/device");
      expect(verificationUri.searchParams.get("redirect_uri")).toBe(
        "matrixos://auth?status=approved",
      );
      expect(verificationUri.searchParams.get("redirect_sig")).toEqual(expect.any(String));
    });

    it("ignores native callbacks for other clients or invalid schemes", async () => {
      const cliRes = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "matrixos-cli",
          redirectUri: "matrixos://auth?status=approved",
        }),
      });
      const invalidRes = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "matrix-os-desktop",
          redirectUri: "https://evil.example/callback",
        }),
      });

      const cliBody = await cliRes.json();
      const invalidBody = await invalidRes.json();
      expect(new URL(cliBody.verificationUri).searchParams.has("redirect_uri")).toBe(false);
      expect(new URL(cliBody.verificationUri).searchParams.has("redirect_sig")).toBe(false);
      expect(new URL(invalidBody.verificationUri).searchParams.has("redirect_uri")).toBe(false);
      expect(new URL(invalidBody.verificationUri).searchParams.has("redirect_sig")).toBe(false);
    });

    it("rejects oversized body with 413", async () => {
      const huge = "x".repeat(8192);
      const body = JSON.stringify({ clientId: huge });
      const res = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // Force the bodyLimit middleware's Content-Length short-circuit;
          // app.request() doesn't set this automatically.
          "content-length": String(Buffer.byteLength(body)),
        },
        body,
      });

      expect(res.status).toBe(413);
    });

    it("logs JSON parse failures before returning invalid_request", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const res = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      });

      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: "invalid_request" });
      expect(errorSpy).toHaveBeenCalledWith(
        "[device/code] JSON parse failed:",
        expect.any(String),
      );
      errorSpy.mockRestore();
    });

    it("uses X-Forwarded-For as a fallback rate-limit key when no proxy IP header is present", async () => {
      for (let i = 0; i < 100; i++) {
        const res = await app.request("/api/auth/device/code", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.10",
          },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        });
        expect(res.status).toBe(200);
      }

      const res = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify({ clientId: "matrixos-cli" }),
      });

      expect(res.status).toBe(429);
      expect((await res.json()).error).toBe("too_many_requests");
    });
  });

  describe("GET /api/support/identity", () => {
    it("signs only the authenticated Sync JWT Clerk subject", async () => {
      const supportIdentitySecret = "posthog-conversations-server-secret";
      const authApp = createAuthRoutes({
        db,
        jwtSecret: JWT_SECRET,
        platformUrl: "https://app.matrix-os.com",
        gatewayUrlForHandle: () => "https://app.matrix-os.com",
        supportIdentitySecret,
      });
      const issued = await issueSyncJwt({
        secret: JWT_SECRET,
        clerkUserId: "user_alice",
        handle: "alice",
        gatewayUrl: "https://app.matrix-os.com",
      });

      const response = await authApp.request(
        "/api/support/identity?distinctId=user_mallory",
        { headers: { authorization: `Bearer ${issued.token}` } },
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        status: "verified",
        distinctId: "user_alice",
        identityHash: createHmac("sha256", supportIdentitySecret)
          .update("user_alice")
          .digest("hex"),
      });
    });

    it("rejects missing or invalid authentication without signing an identity", async () => {
      const supportIdentitySecret = "posthog-conversations-server-secret";
      const authApp = createAuthRoutes({
        db,
        jwtSecret: JWT_SECRET,
        platformUrl: "https://app.matrix-os.com",
        gatewayUrlForHandle: () => "https://app.matrix-os.com",
        supportIdentitySecret,
      });

      const missing = await authApp.request("/api/support/identity");
      const invalid = await authApp.request("/api/support/identity", {
        headers: { authorization: "Bearer invalid-token" },
      });

      expect(missing.status).toBe(401);
      expect(invalid.status).toBe(401);
      await expect(missing.json()).resolves.toEqual({ error: "unauthorized" });
      await expect(invalid.json()).resolves.toEqual({ error: "unauthorized" });
    });

    it("degrades generically when the server signing secret is unavailable", async () => {
      const authApp = createAuthRoutes({
        db,
        jwtSecret: JWT_SECRET,
        platformUrl: "https://app.matrix-os.com",
        gatewayUrlForHandle: () => "https://app.matrix-os.com",
      });
      const issued = await issueSyncJwt({
        secret: JWT_SECRET,
        clerkUserId: "user_alice",
        handle: "alice",
        gatewayUrl: "https://app.matrix-os.com",
      });

      const response = await authApp.request("/api/support/identity", {
        headers: { authorization: `Bearer ${issued.token}` },
      });

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({ status: "unavailable" });
    });
  });

  describe("POST /api/auth/device/token", () => {
    it("returns 428 authorization_pending before approval", async () => {
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      const res = await app.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deviceCode: code.deviceCode,
          clientId: "matrixos-cli",
        }),
      });

      expect(res.status).toBe(428);
      const body = await res.json();
      expect(body.error).toBe("authorization_pending");
    });

    it("returns 429 slow_down on rapid polling", async () => {
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      await app.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: code.deviceCode, clientId: "matrixos-cli" }),
      });
      const res = await app.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: code.deviceCode, clientId: "matrixos-cli" }),
      });

      expect(res.status).toBe(429);
      const body = await res.json();
      expect(body.error).toBe("slow_down");
    });

    it("logs JSON parse failures before returning invalid_request", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const res = await app.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      });

      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: "invalid_request" });
      expect(errorSpy).toHaveBeenCalledWith(
        "[device/token] JSON parse failed:",
        expect.any(String),
      );
      errorSpy.mockRestore();
    });

    it.each([
      { clientId: "matrix-os-desktop", verifiedClient: "matrix-os-desktop" },
      { clientId: "matrix-os-macos", verifiedClient: "matrix-os-macos" },
      { clientId: "matrixos-cli", verifiedClient: undefined },
      { clientId: "other-client", verifiedClient: undefined },
    ])("issues and proxies only Clerk-approved desktop provenance for $clientId", async ({ clientId, verifiedClient }) => {
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId }),
        })
        .then((r) => r.json());

      // simulate approval (skip the HTML form -- approve directly via Clerk session)
      const setCookieRes = await app.request(
        `/auth/device?user_code=${code.userCode}`,
      );
      const cookieHeader = setCookieRes.headers.get("set-cookie") ?? "";
      const csrfMatch = cookieHeader.match(/device_csrf=([^;]+)/);
      expect(csrfMatch).toBeTruthy();
      const csrf = csrfMatch![1];

      const approveRes = await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Bearer clerk-alice",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf,
        }).toString(),
      });
      expect(approveRes.status).toBe(200);
      const successCsp = approveRes.headers.get("content-security-policy") ?? "";
      expect(successCsp).toContain("frame-ancestors 'none'");
      expect(successCsp).toContain("script-src 'self' https://clerk.matrix-os.com");
      expect(successCsp).not.toContain("https://challenges.cloudflare.com");
      expect(successCsp).not.toContain("worker-src");
      expect(successCsp).not.toContain("frame-src");

      const tokenRes = await app.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deviceCode: code.deviceCode,
          clientId: "matrix-os-desktop",
        }),
      });

      expect(tokenRes.status).toBe(200);
      const body = await tokenRes.json();
      expect(body).toMatchObject({
        accessToken: expect.any(String),
        userId: "user_alice",
        handle: "alice",
        expiresAt: expect.any(Number),
      });

      const claims = await verifySyncJwt(body.accessToken, { secret: JWT_SECRET });
      expect(claims.sub).toBe("user_alice");
      expect(claims.handle).toBe("alice");
      expect(claims.session_provenance).toBe("clerk-device");
      expect(claims.verified_human_browser).toBeUndefined();
      expect(claims.client).toBe(verifiedClient);
      expect(claims.verified_human_device).toBe(verifiedClient ? true : undefined);

      const { docker } = createMockDocker();
      const platformSecret = "test-platform-secret";
      const proxy = createApp({
        db,
        orchestrator: createOrchestrator({ db, docker: docker as any }),
        env: { ...process.env, MATRIX_LEGACY_CONTAINER_ROUTING_ENABLED: "true" },
        platformSecret,
      });
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
      try {
        const headers = { host: "app.matrix-os.com", authorization: `Bearer ${body.accessToken}` };
        expect((await proxy.request("/api/ping", { headers })).status).toBe(200);
        expect(fetchMock.mock.calls[0]?.[0]).toBe("http://matrixos-alice:4000/api/ping");

        await insertUserMachine(db, {
          machineId: "device-route-vps",
          clerkUserId: "user_alice",
          handle: "alice",
          publicIPv4: "203.0.113.59",
          hetznerServerId: 123,
          status: "running",
          provisionedAt: new Date().toISOString(),
        });
        for (const path of ["/api/ping", "/vm/alice/api/ping"]) {
          expect((await proxy.request(path, { headers })).status, path).toBe(200);
        }
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
          "http://matrixos-alice:4000/api/ping",
          "https://203.0.113.59:443/api/ping",
          "https://203.0.113.59:443/api/ping",
        ]);
        for (const [, init] of fetchMock.mock.calls) {
          const forwarded = new Headers(init?.headers);
          const runtimeKey = createHmac("sha256", platformSecret).update("alice").digest("hex");
          const userId = forwarded.get("x-platform-user-id");
          expect(userId).toBe(claims.sub);
          expect(forwarded.get("x-matrix-native-app-session")).toBe("1");
          const digest = createHmac("sha256", runtimeKey)
            .update(`matrix-human-device:v1\0${userId}\0${verifiedClient}\0${claims.exp}`).digest("hex");
          expect(forwarded.get("x-matrix-verified-human-device")).toBe(
            verifiedClient ? `${verifiedClient}.${claims.exp}.${digest}` : null,
          );
        }
      } finally {
        fetchMock.mockRestore();
      }
    });

    it("does not grant desktop provenance to a device code approved outside the Clerk route", async () => {
      const created = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "matrix-os-desktop" }),
      });
      expect(created.status).toBe(200);
      const code = await created.json();
      await createDeviceFlow({ db, verificationBase: "https://app.matrix-os.com" })
        .approveDeviceCode(code.userCode, "user_alice");
      const response = await app.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: code.deviceCode }),
      });
      expect(response.status).toBe(200);
      const { accessToken } = await response.json();
      const claims = await verifySyncJwt(accessToken, { secret: JWT_SECRET });
      expect(claims.session_provenance).toBe("clerk-device");
      expect(claims.client).toBeUndefined();
      expect(claims.verified_human_device).toBeUndefined();
    });

    it("returns a token for VPS-native users stored only in user_machines", async () => {
      await insertUserMachine(db, {
        machineId: "machine_bob",
        clerkUserId: "user_bob",
        handle: "bob",
        status: "running",
        provisionedAt: new Date().toISOString(),
      });
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      const setCookieRes = await app.request(
        `/auth/device?user_code=${code.userCode}`,
      );
      const csrf = (setCookieRes.headers.get("set-cookie") ?? "").match(
        /device_csrf=([^;]+)/,
      )![1];

      const approveRes = await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Bearer clerk-bob",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf,
        }).toString(),
      });
      expect(approveRes.status).toBe(200);

      const tokenRes = await app.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deviceCode: code.deviceCode,
          clientId: "matrixos-cli",
        }),
      });

      expect(tokenRes.status).toBe(200);
      const body = await tokenRes.json();
      expect(body).toMatchObject({
        accessToken: expect.any(String),
        userId: "user_bob",
        handle: "bob",
        expiresAt: expect.any(Number),
      });

      const claims = await verifySyncJwt(body.accessToken, { secret: JWT_SECRET });
      expect(claims.sub).toBe("user_bob");
      expect(claims.handle).toBe("bob");
    });

    it("issues a runtime-scoped token for the computer selected during approval", async () => {
      await insertUserMachine(db, {
        machineId: "machine_bob_primary",
        clerkUserId: "user_bob",
        handle: "bob",
        runtimeSlot: "primary",
        status: "running",
        provisionedAt: new Date().toISOString(),
      });
      await insertUserMachine(db, {
        machineId: "machine_bob_preview",
        clerkUserId: "user_bob",
        handle: "pr-992",
        runtimeSlot: "pr-992",
        provisioningClass: "preview",
        status: "running",
        provisionedAt: new Date().toISOString(),
      });
      const authApp = createAuthRoutes({
        db,
        clerkAuth: createClerkAuth({
          verifyToken: vi.fn().mockResolvedValue({ sub: "user_bob" }),
        }),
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
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf: csrf ?? "",
          runtimeSlot: "pr-992",
        }).toString(),
      });
      expect(approval.status).toBe(200);

      const tokenResponse = await authApp.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: code.deviceCode, clientId: "matrixos-cli" }),
      });
      expect(tokenResponse.status).toBe(200);
      const tokenBody = await tokenResponse.json();
      expect(tokenBody).toMatchObject({ handle: "pr-992", runtimeSlot: "pr-992" });
      await expect(verifySyncJwt(tokenBody.accessToken, { secret: JWT_SECRET })).resolves.toMatchObject({
        sub: "user_bob",
        handle: "pr-992",
        runtime_slot: "pr-992",
      });

      const meResponse = await authApp.request("/api/me", {
        headers: { authorization: `Bearer ${tokenBody.accessToken}` },
      });
      expect(meResponse.status).toBe(200);
      await expect(meResponse.json()).resolves.toMatchObject({
        handle: "pr-992",
        runtimeSlot: "pr-992",
        gatewayUrl: "https://app.matrix-os.com/vm/pr-992",
      });
    });

    it("rejects a selected computer that is not accessible to the approving user", async () => {
      await insertUserMachine(db, {
        machineId: "machine_bob_preview",
        clerkUserId: "user_bob",
        handle: "pr-992",
        runtimeSlot: "pr-992",
        provisioningClass: "preview",
        status: "running",
        provisionedAt: new Date().toISOString(),
      });
      const code = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "matrixos-cli" }),
      }).then((response) => response.json());
      const approvalPage = await app.request(`/auth/device?user_code=${code.userCode}`);
      const csrf = (approvalPage.headers.get("set-cookie") ?? "").match(/device_csrf=([^;]+)/)?.[1];

      const approval = await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Bearer clerk-alice",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf: csrf ?? "",
          runtimeSlot: "pr-992",
        }).toString(),
      });

      expect(approval.status).toBe(404);
      await expect(approval.json()).resolves.toEqual({ error: "computer_unavailable" });
    });

    it("issues a runtime-scoped token to an authorized preview collaborator", async () => {
      await insertUserMachine(db, {
        machineId: "machine_bob_preview_shared",
        clerkUserId: "user_bob",
        handle: "pr-993",
        runtimeSlot: "pr-993",
        provisioningClass: "preview",
        accessClerkUserIds: ["user_alice"],
        status: "running",
        provisionedAt: new Date().toISOString(),
      });
      const code = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "matrix-os-desktop" }),
      }).then((response) => response.json());
      const approvalPage = await app.request(`/auth/device?user_code=${code.userCode}`);
      const csrf = (approvalPage.headers.get("set-cookie") ?? "").match(/device_csrf=([^;]+)/)?.[1];

      const approval = await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Bearer clerk-alice",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf: csrf ?? "",
          runtimeSlot: "pr-993",
        }).toString(),
      });
      expect(approval.status).toBe(200);

      const tokenResponse = await app.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: code.deviceCode, clientId: "matrix-os-desktop" }),
      });
      expect(tokenResponse.status).toBe(200);
      const tokenBody = await tokenResponse.json();
      expect(tokenBody).toMatchObject({
        userId: "user_alice",
        handle: "pr-993",
        runtimeSlot: "pr-993",
      });
      await expect(verifySyncJwt(tokenBody.accessToken, { secret: JWT_SECRET })).resolves.toMatchObject({
        sub: "user_alice",
        handle: "pr-993",
        runtime_slot: "pr-993",
      });
    });

    it("ignores stale legacy containers when issuing VPS-native device tokens", async () => {
      await insertContainer(db, {
        handle: "stale-bob",
        clerkUserId: "user_bob",
        port: 5101,
        shellPort: 6101,
        status: "stopped",
      });
      await insertUserMachine(db, {
        machineId: "machine_bob",
        clerkUserId: "user_bob",
        handle: "bob",
        status: "running",
        provisionedAt: new Date().toISOString(),
      });
      const authApp = createAuthRoutes({
        db,
        clerkAuth: createClerkAuth({
          verifyToken: vi.fn().mockResolvedValue({ sub: "user_bob" }),
        }),
        jwtSecret: JWT_SECRET,
        platformUrl: "https://app.matrix-os.com",
        gatewayUrlForHandle: (handle) => `https://${handle}.matrix.test`,
        ignoreLegacyContainers: true,
      });
      const code = await authApp
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      const setCookieRes = await authApp.request(
        `/auth/device?user_code=${code.userCode}`,
      );
      const csrf = (setCookieRes.headers.get("set-cookie") ?? "").match(
        /device_csrf=([^;]+)/,
      )![1];

      const approveRes = await authApp.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Bearer clerk-bob",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf,
        }).toString(),
      });
      expect(approveRes.status).toBe(200);

      const tokenRes = await authApp.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deviceCode: code.deviceCode,
          clientId: "matrixos-cli",
        }),
      });

      expect(tokenRes.status).toBe(200);
      const body = await tokenRes.json();
      expect(body).toMatchObject({
        accessToken: expect.any(String),
        userId: "user_bob",
        handle: "bob",
      });
      const claims = await verifySyncJwt(body.accessToken, { secret: JWT_SECRET });
      expect(claims.sub).toBe("user_bob");
      expect(claims.handle).toBe("bob");
      expect(claims.gateway_url).toBe("https://bob.matrix.test");
    });
  });

  describe("POST /auth/device/approve", () => {
    it("rejects with 401 when no Clerk session is present", async () => {
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      const setCookieRes = await app.request(
        `/auth/device?user_code=${code.userCode}`,
      );
      const csrf = (setCookieRes.headers.get("set-cookie") ?? "").match(
        /device_csrf=([^;]+)/,
      )![1];

      const res = await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({ userCode: code.userCode, csrf }).toString(),
      });
      expect(res.status).toBe(401);
    });

    it("returns a native callback handoff page after approval when requested", async () => {
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            clientId: "matrix-os-desktop",
            redirectUri: "matrixos://auth?status=approved",
          }),
        })
        .then((r) => r.json());

      const setCookieRes = await app.request(code.verificationUri);
      const csrf = (setCookieRes.headers.get("set-cookie") ?? "").match(
        /device_csrf=([^;]+)/,
      )![1];
      const verificationUri = new URL(code.verificationUri);
      const redirectSig = verificationUri.searchParams.get("redirect_sig");
      const html = await setCookieRes.text();
      expect(html).toContain('id="native-redirect-uri"');
      expect(html).toContain('id="native-redirect-sig"');
      expect(html).toContain("matrixos://auth?status=approved");
      expect(redirectSig).toEqual(expect.any(String));

      const approveRes = await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Bearer clerk-alice",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf,
          redirectUri: "matrixos://auth?status=approved",
          redirectSig: redirectSig ?? "",
        }).toString(),
      });

      expect(approveRes.status).toBe(200);
      const successHtml = await approveRes.text();
      expect(successHtml).toContain("Return to Matrix OS");
      expect(successHtml).toContain("You&#39;re connected");
      expect(successHtml).toContain("Opening Matrix OS");
      expect(successHtml).toContain(desktopPalette.forest);
      expect(successHtml).toContain("Bricolage Grotesque");
      expect(successHtml).toContain("prefers-reduced-motion");
      expect(successHtml).toContain('<svg class="rabbit-mark success-rabbit"');
      expect(successHtml).toContain(`.success-rabbit{color:${desktopPalette.forest}`);
      expect(successHtml).not.toContain('<div class="mark" aria-hidden="true">M</div>');
      expect(successHtml).not.toContain("background:#0a0a0a");
      expect(successHtml).toContain("matrixos://auth?status=approved");
      expect(successHtml).toContain('http-equiv="refresh"');
    });

    it("ignores manually appended native callbacks without the macOS signature", async () => {
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      const setCookieRes = await app.request(
        `/auth/device?user_code=${code.userCode}&redirect_uri=${encodeURIComponent("matrixos://auth?status=approved")}`,
      );
      const csrf = (setCookieRes.headers.get("set-cookie") ?? "").match(
        /device_csrf=([^;]+)/,
      )![1];
      const html = await setCookieRes.text();
      expect(html).not.toContain("matrixos://auth?status=approved");

      const approveRes = await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Bearer clerk-alice",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf,
          redirectUri: "matrixos://auth?status=approved",
        }).toString(),
      });

      expect(approveRes.status).toBe(200);
      const successHtml = await approveRes.text();
      expect(successHtml).not.toContain("matrixos://auth?status=approved");
      expect(successHtml).not.toContain('http-equiv="refresh"');
    });

    it("leaves the device code pending when approval only carries the CSRF cookie", async () => {
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      const setCookieRes = await app.request(
        `/auth/device?user_code=${code.userCode}`,
      );
      const csrf = (setCookieRes.headers.get("set-cookie") ?? "").match(
        /device_csrf=([^;]+)/,
      )![1];

      const approveRes = await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({ userCode: code.userCode, csrf }).toString(),
      });
      expect(approveRes.status).toBe(401);

      const tokenRes = await app.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deviceCode: code.deviceCode,
          clientId: "matrixos-cli",
        }),
      });
      expect(tokenRes.status).toBe(428);
      await expect(tokenRes.json()).resolves.toEqual({
        error: "authorization_pending",
      });
    });

    it("rejects with 403 when CSRF cookie does not match form field", async () => {
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      const res = await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Bearer clerk-alice",
          cookie: `device_csrf=cookie-value`,
        },
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf: "form-value-mismatch",
        }).toString(),
      });
      expect(res.status).toBe(403);
    });

    it("logs form parse failures before returning invalid_request", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      const setCookieRes = await app.request(
        `/auth/device?user_code=${code.userCode}`,
      );
      const csrf = (setCookieRes.headers.get("set-cookie") ?? "").match(
        /device_csrf=([^;]+)/,
      )![1];

      const res = await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          // Missing multipart boundary exercises the real parser failure path.
          "content-type": "multipart/form-data",
          authorization: "Bearer clerk-alice",
          cookie: `device_csrf=${csrf}`,
        },
        body: "malformed multipart content",
      });

      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: "invalid_request" });
      expect(errorSpy).toHaveBeenCalledWith("[device-flow] Form parse failed:", expect.stringMatching(/boundary|multipart|formdata/i));

      const tokenRes = await app.request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: code.deviceCode, clientId: "matrixos-cli" }),
      });
      expect(tokenRes.status).toBe(428);
      await expect(tokenRes.json()).resolves.toEqual({ error: "authorization_pending" });

      errorSpy.mockRestore();
    });
  });

  describe("GET /auth/device", () => {
    it("renders the approval HTML and sets a CSRF cookie", async () => {
      const res = await app.request("/auth/device?user_code=BCDF-GHJK");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(res.headers.get("content-security-policy")).toContain("script-src");
      expect(res.headers.get("content-security-policy")).toContain("'nonce-");
      expect(res.headers.get("content-security-policy")).toContain("https://challenges.cloudflare.com");
      expect(res.headers.get("content-security-policy")).toContain("worker-src 'self' blob:");
      expect(res.headers.get("content-security-policy")).toContain("frame-src https://challenges.cloudflare.com");
      expect(res.headers.get("content-security-policy")).toContain(
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      );
      expect(res.headers.get("content-security-policy")).toContain("https://fonts.googleapis.com");
      expect(res.headers.get("content-security-policy")).toContain("font-src 'self' https://fonts.gstatic.com");
      expect(res.headers.get("content-security-policy")).not.toMatch(
        /script-src[^;]*'unsafe-inline'/,
      );
      const cookie = res.headers.get("set-cookie") ?? "";
      expect(cookie).toMatch(/device_csrf=[A-Fa-f0-9]+/);
      expect(cookie).toMatch(/HttpOnly/);
      const html = await res.text();
      expect(html).toContain("Approve once to securely open your private computer from this device.");
      expect(html).toContain("One account. One private computer. Every surface.");
      expect(html).toContain("color: rgba(252, 252, 248, 0.9);");
      expect(html).not.toContain('class="terminal-window"');
      expect(html).not.toContain(">matrix login<");
      expect(html).not.toContain("shell attach -c main");
      expect(html).not.toContain('id="instance-line"');
      expect(html).toContain('id="identity-card"');
      expect(html).toContain('id="identity-avatar"');
      expect(html).toContain('id="identity-name"');
      expect(html).toContain('id="identity-username"');
      expect(html).toContain('id="identity-email"');
      expect(html).toContain('id="computer-select"');
      expect(html).toContain("Approve and connect");
      expect(html).toContain("fetchWithTimeout('/api/auth/computers?include=owned'");
      expect(html).toContain("body.set('runtimeSlot', selectedRuntimeSlot)");
      expect(html).toContain("return 'auth';");
      expect(html).toContain("return !deviceRequestClosed && renderComputers(payload) ? 'ok' : 'empty';");
      expect(html).toContain("if (computerState === 'error') {");
      expect(html).toContain("showSignedInRecoveryState();");
      const continueStart = html.indexOf("async function continueDeviceOnboarding");
      const inventoryRequest = html.indexOf("var computerState = await loadComputers(token);", continueStart);
      const appSessionRequest = html.indexOf("fetchWithTimeout('/api/auth/app-session'", continueStart);
      expect(inventoryRequest).toBeGreaterThan(continueStart);
      expect(appSessionRequest).toBeGreaterThan(inventoryRequest);
      expect(html.indexOf("if (computerState === 'ok') {", continueStart)).toBeLessThan(appSessionRequest);
    });

    it("starts signed-out CLI approval on signup and sends runtime setup to the shell billing tab", async () => {
      const res = await app.request("/auth/device?user_code=BCDF-GHJK");
      const html = await res.text();

      expect(html).toContain("window.Clerk.mountSignUp");
      expect(html).toContain("signInUrl: deviceAuthUrl('sign-in')");
      expect(html).toContain("window.Clerk.mountSignIn");
      expect(html).toContain("signUpUrl: deviceAuthUrl('sign-up')");
      expect(html).toContain("fallbackRedirectUrl: approvalUrl");
      expect(html).toContain("fetchWithTimeout('/api/auth/app-session'");
      expect(html).toContain("if (res.status === 402 || res.status === 404) {");
      expect(html).toContain("redirectToBillingSetup()");
      expect(html).toContain("device_return");
      expect(html).not.toContain("fetchWithTimeout('/api/auth/provision-runtime'");
      expect(html).not.toContain("fetchWithTimeout('/billing/checkout'");
      expect(html).not.toContain("Provision Matrix computer");
      expect(html).not.toContain("Start checkout");
      expect(html).toContain(
        "approve.disabled = actionsDisabled || !runtimeReady || form?.style.display === 'none';",
      );
      expect(html).toContain("delete signin.dataset.mounted;");
      const continueStart = html.indexOf("async function continueDeviceOnboarding");
      expect(html.indexOf("var token = await clerkTokenOrNull();", continueStart)).toBeLessThan(
        html.indexOf("showLoadingState('Checking your Matrix computer...');", continueStart),
      );
      expect(html).toContain(
        '<form id="confirm-area" method="POST" action="/auth/device/approve" style="display:none">',
      );
    });

    it("routes every missing-runtime response directly through browser billing setup", async () => {
      const res = await app.request("/auth/device?user_code=BCDF-GHJK");
      const html = await res.text();

      const branchStart = html.indexOf("if (res.status === 402 || res.status === 404) {");
      const billingRedirect = html.indexOf("redirectToBillingSetup();", branchStart);
      const fallbackRecovery = html.indexOf("showSignedInRecoveryState();", branchStart);

      expect(branchStart).toBeGreaterThanOrEqual(0);
      expect(billingRedirect).toBeGreaterThan(branchStart);
      expect(fallbackRecovery).toBeGreaterThan(billingRedirect);
      expect(html).toContain(
        "New and unprovisioned clients continue through browser billing and return here afterward.",
      );
      expect(html).not.toContain("showRuntimeSetupState()");
    });

    it("renders native desktop approval copy with a signed app redirect", async () => {
      const codeRes = await app.request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "matrix-os-desktop",
          redirectUri: "matrixos://auth?status=approved",
        }),
      });
      const code = await codeRes.json();
      const verificationUri = new URL(code.verificationUri);
      const res = await app.request(`${verificationUri.pathname}${verificationUri.search}`);
      const html = await res.text();

      expect(html).toContain("Approve Matrix OS app");
      expect(html).toContain("Allow this device to open your Matrix OS cloud computer.");
      expect(html).toContain(
        '<h1><span class="stage-title-line">Connect</span><span class="stage-title-line stage-title-product">Matrix OS</span></h1>',
      );
      expect(html).toContain(".stage-title-line { display: block; }");
      expect(html).toContain(".stage-title-product { white-space: nowrap; }");
      expect(html).toContain("Approve once to securely open your private computer from this device.");
      expect(html).not.toContain("3-day trial for eligible accounts");
      expect(html).not.toContain('class="trial-note"');
      expect(html).not.toContain("free trial");
      expect(html).not.toContain("3 days by default");
      expect(html).not.toContain("Stripe Checkout");
      expect(html).not.toContain("New hosted accounts include a 3-day free trial");
      expect(html).toContain("Bricolage Grotesque");
      expect(html).toMatch(/<style nonce="[^"]+">/);
      expect(html).toContain('href="https://fonts.googleapis.com"');
      expect(html).toContain('href="https://fonts.gstatic.com" crossorigin');
      expect(html).toContain("family=Bricolage+Grotesque:opsz,wght@12..96,200..800&amp;display=swap");
      expect(html).toContain(`font-family: ${desktopFonts.display};`);
      expect(html).toContain("font-optical-sizing: auto;");
      expect(html).toContain('font-variation-settings: "wdth" 100;');
      expect(html).toContain(`fontFamily: '${desktopFonts.display}'`);
      expect(html).toContain('<span class="brand-name">Matrix OS</span>');
      expect(html).toContain(".brand-name {");
      expect(html).toContain('font-family: "Bricolage Grotesque", sans-serif;');
      expect(html).toContain("font-weight: 800;");
      expect(html).toContain("font-weight: 700;");
      expect(html).toMatch(/\.stage-content h1 \{[\s\S]*?font-weight: 700;/);
      expect(html).toMatch(/\.panel h2, \.device-state h2 \{[\s\S]*?font-weight: 700;/);
      expect(html).toContain(".panel-intro { display: grid; gap: 16px; }");
      expect(html).toContain(desktopPalette.forest);
      expect(html).toContain(desktopPalette.green);
      expect(html).toContain(desktopPalette.stageStart);
      expect(html).toContain(desktopPalette.forestHover);
      expect(html).toContain(desktopPalette.danger);
      expect(html).toContain("appearance: clerkAppearance");
      expect(html).toContain("colorPrimary: '#0E3422'");
      expect(html).not.toContain("var nativeApp = true;");
      expect(html).toContain("Checking Matrix OS");
      expect(html).toContain("redirectToBillingSetup()");
      expect(html).not.toContain("Create or activate your Matrix computer first");
      expect(html).toContain('<svg class="rabbit-mark rabbit-mark-phosphor"');
      expect(html).toContain(".rabbit-mark-phosphor { color: var(--green);");
      expect(html).not.toContain('<span class="brand-mark">M</span>');
      expect(html).not.toContain(".brand-mark {");
      expect(html).toContain('id="native-redirect-uri"');
      expect(html).toContain('value="matrixos://auth?status=approved"');
      expect(html).toContain('id="native-redirect-sig"');
      expect(html).not.toContain("Approve Matrix CLI");
      expect(html).not.toContain("Setting up Matrix CLI");
    });

    it("submits approval with an explicit Clerk bearer token", async () => {
      const res = await app.request("/auth/device?user_code=BCDF-GHJK");
      const html = await res.text();

      expect(html).toContain("window.Clerk.session.getToken()");
      expect(html).toContain("Authorization: `Bearer ${token}`");
      expect(html).toContain("new URLSearchParams");
      expect(html).toContain("userCode");
      expect(html).toContain("csrf");
      // The form never falls through to a native POST: an in-flight approval or a denial
      // must not submit a second time, so preventDefault runs before every guard.
      const guard = "if (!window.Clerk || deviceAction !== null || deviceRequestClosed) return;";
      const submitStart = html.indexOf("async function submitApproval");
      expect(html.indexOf("event.preventDefault();", submitStart)).toBeLessThan(
        html.indexOf(guard, submitStart),
      );
      expect(html.indexOf(guard, submitStart)).toBeGreaterThan(submitStart);
      expect(html).toContain(
        '<form id="confirm-area" method="POST" action="/auth/device/approve" style="display:none">',
      );
      expect(html).toContain("var html = await res.text();");
      expect(html.indexOf("var html = await res.text();")).toBeLessThan(
        html.indexOf("document.open();"),
      );
      expect(html).toContain('id="confirm-button"');
      expect(html).toContain('id="clerk-script"');
      expect(html).not.toContain('onload="initClerk()"');
      expect(html).toContain("forceRedirectUrl: approvalUrl");
      expect(html).toContain("fallbackRedirectUrl: approvalUrl");
      expect(html).toContain("signInForceRedirectUrl: approvalUrl");
      expect(html).not.toContain("afterSignInUrl");
    });

    it("escapes the Clerk publishable key in the approval page", async () => {
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_"bad"&<tag>';

      const res = await app.request("/auth/device?user_code=BCDF-GHJK");
      const html = await res.text();

      expect(html).toContain('data-clerk-publishable-key="pk_test_&quot;bad&quot;&amp;&lt;tag&gt;"');
      expect(html).not.toContain('data-clerk-publishable-key="pk_test_"bad"&<tag>"');
      expect(html).toMatch(/<script nonce="[^"]+"/);
    });
  });

  describe("GET /api/me", () => {
    it("returns the user's handle and gateway URL when authed with a sync JWT", async () => {
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      const setCookieRes = await app.request(
        `/auth/device?user_code=${code.userCode}`,
      );
      const csrf = (setCookieRes.headers.get("set-cookie") ?? "").match(
        /device_csrf=([^;]+)/,
      )![1];

      await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Bearer clerk-alice",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf,
        }).toString(),
      });

      const tokenRes = await app
        .request("/api/auth/device/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            deviceCode: code.deviceCode,
            clientId: "matrixos-cli",
          }),
        })
        .then((r) => r.json());

      const meRes = await app.request("/api/me", {
        headers: { authorization: `Bearer ${tokenRes.accessToken}` },
      });
      expect(meRes.status).toBe(200);
      const me = await meRes.json();
      expect(me.handle).toBe("alice");
      expect(me.gatewayUrl).toBe("https://app.matrix-os.com");
    });

    it("resolves /api/me for VPS-native users stored only in user_machines", async () => {
      await insertUserMachine(db, {
        machineId: "machine_bob",
        clerkUserId: "user_bob",
        handle: "bob",
        status: "running",
        provisionedAt: new Date().toISOString(),
      });
      const code = await app
        .request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "matrixos-cli" }),
        })
        .then((r) => r.json());

      const setCookieRes = await app.request(
        `/auth/device?user_code=${code.userCode}`,
      );
      const csrf = (setCookieRes.headers.get("set-cookie") ?? "").match(
        /device_csrf=([^;]+)/,
      )![1];

      await app.request("/auth/device/approve", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Bearer clerk-bob",
          cookie: `device_csrf=${csrf}`,
        },
        body: new URLSearchParams({
          userCode: code.userCode,
          csrf,
        }).toString(),
      });
      const tokenBody = await app
        .request("/api/auth/device/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            deviceCode: code.deviceCode,
            clientId: "matrixos-cli",
          }),
        })
        .then((r) => r.json());

      const meRes = await app.request("/api/me", {
        headers: { authorization: `Bearer ${tokenBody.accessToken}` },
      });

      expect(meRes.status).toBe(200);
      await expect(meRes.json()).resolves.toMatchObject({
        userId: "user_bob",
        handle: "bob",
        gatewayUrl: "https://app.matrix-os.com",
      });
    });

    it("rejects a sync JWT whose subject does not own the claimed container handle", async () => {
      const issued = await issueSyncJwt({
        secret: JWT_SECRET,
        clerkUserId: "user_mallory",
        handle: "alice",
        gatewayUrl: "https://app.matrix-os.com",
      });

      const res = await app.request("/api/me", {
        headers: { authorization: `Bearer ${issued.token}` },
      });

      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ error: "unauthorized" });
    });

    it("emits telemetry when rejecting a sync JWT for a cross-user handle lookup", async () => {
      const captureEvent = vi.fn();
      const authApp = createAuthRoutes({
        db,
        jwtSecret: JWT_SECRET,
        platformUrl: "https://app.matrix-os.com",
        gatewayUrlForHandle: () => "https://app.matrix-os.com",
        captureEvent,
      });
      const issued = await issueSyncJwt({
        secret: JWT_SECRET,
        clerkUserId: "user_mallory",
        handle: "alice",
        gatewayUrl: "https://app.matrix-os.com",
      });

      const res = await authApp.request("/api/me", {
        headers: { authorization: `Bearer ${issued.token}` },
      });

      expect(res.status).toBe(401);
      expect(captureEvent).toHaveBeenCalledWith(
        "cli_runtime_lookup_unauthorized",
        expect.objectContaining({
          source: "platform-device-auth",
          shell_surface: "cli_tui",
        }),
      );
    });

    it("rejects a sync JWT whose subject does not own the claimed VPS-native handle", async () => {
      await insertUserMachine(db, {
        machineId: "machine_bob",
        clerkUserId: "user_bob",
        handle: "bob",
        status: "running",
        provisionedAt: new Date().toISOString(),
      });
      const issued = await issueSyncJwt({
        secret: JWT_SECRET,
        clerkUserId: "user_mallory",
        handle: "bob",
        gatewayUrl: "https://app.matrix-os.com",
      });

      const res = await app.request("/api/me", {
        headers: { authorization: `Bearer ${issued.token}` },
      });

      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ error: "unauthorized" });
    });

    it("returns 401 when Authorization header is missing", async () => {
      const res = await app.request("/api/me");
      expect(res.status).toBe(401);
    });

    it("rate limits repeated invalid JWT lookups from the same client IP", async () => {
      for (let i = 0; i < 100; i++) {
        const res = await app.request("/api/me", {
          headers: {
            authorization: "Bearer not-a-valid-sync-jwt",
            "x-forwarded-for": "203.0.113.44",
          },
        });
        expect(res.status).toBe(401);
      }

      const res = await app.request("/api/me", {
        headers: {
          authorization: "Bearer not-a-valid-sync-jwt",
          "x-forwarded-for": "203.0.113.44",
        },
      });

      expect(res.status).toBe(429);
      await expect(res.json()).resolves.toEqual({ error: "too_many_requests" });
    });
  });
});
