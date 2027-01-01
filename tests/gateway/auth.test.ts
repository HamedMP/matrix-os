import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { createCustomMcpProjectionRoutes } from "../../packages/gateway/src/integrations/custom-mcp/projection-routes.js";
import { mapRequestPrincipalError, requireRequestPrincipal, isRequestPrincipalError } from "../../packages/gateway/src/request-principal.js";
import { buildPlatformVerificationToken } from "../../packages/platform/src/platform-token.js";
import { buildPlatformUserProof } from "../../packages/platform/src/session-routing-websocket.js";

const WEBHOOK_PROVIDERS = new Set(["twilio", "mock"]);
const PREVIEW_HANDLE = "pr-1530";
const PLATFORM_SECRET = "test-platform-secret-for-auth-contract";
const TEST_TOKEN = buildPlatformVerificationToken(PREVIEW_HANDLE, PLATFORM_SECRET);

function mockContext(path: string, authHeader?: string, queryToken?: string, ip?: string, headers: Record<string, string> = {}) {
  const url = queryToken
    ? `http://localhost:4000${path}?token=${queryToken}`
    : `http://localhost:4000${path}`;
  return {
    req: {
      path,
      url,
      raw: new Request(url),
      header: (name: string) => {
        const lower = name.toLowerCase();
        if (name === "Authorization") return authHeader;
        if ((name === "X-Forwarded-For" || lower === "x-forwarded-for") && ip) return ip;
        return headers[name] ?? headers[lower];
        return undefined;
      },
    },
    json: (body: unknown, status?: number) => ({ body, status: status ?? 200 }),
  } as any;
}

function createTestApp() {
  const app = new Hono();
  app.use("*", authMiddleware(TEST_TOKEN));

  // Protected API route
  app.get("/api/apps/:slug/manifest", (c) => c.json({ ok: true }));
  app.post("/api/apps/:slug/session", (c) => c.json({ ok: true }));
  app.post("/api/apps/:slug/session-token", (c) => c.json({ ok: true }));
  app.post("/api/apps/:slug/ack", (c) => c.json({ ok: true }));

  // App iframe route (should be exempted)
  app.get("/apps/:slug/*", (c) => c.json({ ok: true, slug: c.req.param("slug") }));

  // Regular protected route
  app.get("/api/conversations", (c) => c.json({ ok: true }));
  app.get("/api/principal", (c) => c.json(requireRequestPrincipal(c, {
    configuredUserId: "preview_owner",
    isTrustedSingleUserGateway: true,
  })));

  return app;
}

describe("T133: Auth token middleware", () => {
  it("lets a preview MCP projection use its route-scoped staging credential only", async () => {
    const originalRuntime = process.env.MATRIX_PREVIEW_RUNTIME;
    const originalToken = process.env.MATRIX_PREVIEW_CUSTOM_MCP_TOKEN;
    process.env.MATRIX_PREVIEW_RUNTIME = "true";
    process.env.MATRIX_PREVIEW_CUSTOM_MCP_TOKEN = "staging-scoped-token";
    const homePath = mkdtempSync(join(tmpdir(), "matrix-preview-mcp-auth-"));
    try {
      const app = new Hono();
      app.use("*", authMiddleware("production-runtime-token"));
      app.route("/api/internal/mcp-projection", createCustomMcpProjectionRoutes({
        homePath, token: "staging-scoped-token", clerkUserId: "chat-share-preview-fixture-pr-1871",
      }));
      app.get("/api/conversations", (c) => c.json({ ok: true }));

      const projection = "/api/internal/mcp-projection/11111111-1111-4111-8111-111111111111";
      expect((await app.request(projection, { headers: {
        authorization: "Bearer staging-scoped-token",
        "x-matrix-clerk-user-id": "chat-share-preview-fixture-pr-1871",
      } })).status).toBe(404);
      expect((await app.request(projection, { headers: {
        authorization: "Bearer staging-scoped-token",
        "x-matrix-clerk-user-id": "wrong-owner",
      } })).status).toBe(401);
      expect((await app.request("/api/conversations", {
        headers: { authorization: "Bearer staging-scoped-token", "x-forwarded-for": "203.0.113.99" },
      })).status).toBe(401);
    } finally {
      rmSync(homePath, { recursive: true, force: true });
      if (originalRuntime === undefined) delete process.env.MATRIX_PREVIEW_RUNTIME;
      else process.env.MATRIX_PREVIEW_RUNTIME = originalRuntime;
      if (originalToken === undefined) delete process.env.MATRIX_PREVIEW_CUSTOM_MCP_TOKEN;
      else process.env.MATRIX_PREVIEW_CUSTOM_MCP_TOKEN = originalToken;
    }
  });
  it("rejects protected requests when no token is configured", async () => {
    const mw = authMiddleware(undefined);
    let nextCalled = false;
    const result = await mw(mockContext("/api/message"), async () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("allows explicit local insecure mode when no token is configured", async () => {
    const original = process.env.MATRIX_AUTH_ALLOW_INSECURE_DEV;
    process.env.MATRIX_AUTH_ALLOW_INSECURE_DEV = "1";
    const mw = authMiddleware(undefined);
    let nextCalled = false;
    try {
      await mw(mockContext("/api/message"), async () => { nextCalled = true; });
      expect(nextCalled).toBe(true);
    } finally {
      if (original === undefined) {
        delete process.env.MATRIX_AUTH_ALLOW_INSECURE_DEV;
      } else {
        process.env.MATRIX_AUTH_ALLOW_INSECURE_DEV = original;
      }
    }
  });

  it("allows health endpoint without token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(mockContext("/health"), async () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
  });

  it("rejects API requests without token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    const result = await mw(mockContext("/api/message"), async () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("rejects API requests with wrong token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    const result = await mw(
      mockContext("/api/message", "Bearer wrong-token"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("allows API requests with correct token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(
      mockContext("/api/message", "Bearer secret-token"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("uses the platform-signed viewer identity as the request principal", async () => {
    const app = createTestApp();
    const viewerId = "user_preview_viewer";
    const proof = buildPlatformUserProof(PREVIEW_HANDLE, viewerId, PLATFORM_SECRET);

    const response = await app.request("/api/principal", {
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        "x-platform-user-id": viewerId,
        "x-platform-verified": proof,
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      userId: viewerId,
      source: "platform-verified",
    });
  });

  it("does not trust a platform viewer identity with an invalid proof", async () => {
    const app = createTestApp();

    const response = await app.request("/api/principal", {
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        "x-platform-user-id": "user_preview_viewer",
        "x-platform-verified": "0".repeat(64),
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      userId: "preview_owner",
      source: "configured-container",
    });
  });

  it("delegates the exact terminal acceptance path to its request-signature verifier", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(
      mockContext(
        "/api/internal/terminal-acceptance/run",
        undefined,
        undefined,
        undefined,
        { "x-real-ip": "10.44.0.1" },
      ),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);

    nextCalled = false;
    const result = await mw(
      mockContext("/api/internal/terminal-acceptance/other", undefined, undefined, "10.44.0.2"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("isolates the signed terminal acceptance burst from failed-auth lockouts", async () => {
    const mw = authMiddleware("secret-token");
    const testIp = "10.44.0.3";
    for (let i = 0; i < 11; i++) {
      await mw(
        mockContext("/api/message", "Bearer wrong", undefined, testIp),
        async () => {},
      );
    }

    for (let i = 0; i < 20; i++) {
      let nextCalled = false;
      const result = await mw(
        mockContext(
          "/api/internal/terminal-acceptance/run",
          undefined,
          undefined,
          undefined,
          { "x-real-ip": testIp },
        ),
        async () => { nextCalled = true; },
      );
      expect(result?.status).not.toBe(429);
      expect(nextCalled).toBe(true);
    }
  });

  it("rate-limits signed terminal acceptance verification at its dedicated ceiling", async () => {
    const mw = authMiddleware("secret-token");
    const testIp = "10.44.0.4";
    for (let i = 0; i < 64; i++) {
      let nextCalled = false;
      await mw(
        mockContext(
          "/api/internal/terminal-acceptance/run",
          undefined,
          undefined,
          undefined,
          { "x-real-ip": testIp },
        ),
        async () => { nextCalled = true; },
      );
      expect(nextCalled).toBe(true);
    }

    let nextCalled = false;
    const result = await mw(
      mockContext(
        "/api/internal/terminal-acceptance/run",
        undefined,
        undefined,
        undefined,
        { "x-real-ip": testIp },
      ),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(429);
  });

  it("delegates collaboration HTTP routes to their signed-proof verifier", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(
      mockContext(
        "/api/collaboration/runtimes/vps:10000000-0000-4000-8000-000000000001/scopes/preflight",
        undefined,
        undefined,
        undefined,
        { "x-real-ip": "10.66.0.1" },
      ),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);

    nextCalled = false;
    const lookalike = await mw(
      mockContext("/api/collaboration-unsafe/scopes", undefined, undefined, "10.66.0.2"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(lookalike?.status).toBe(401);
  });

  it("delegates only the exact platform speech config route to its upgrade-token verifier", async () => {
    const mw = authMiddleware("user-token");
    let nextCalled = false;
    await mw(
      mockContext("/api/internal/platform-speech/config", "Bearer upgrade-token", undefined, "10.67.0.1"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);

    nextCalled = false;
    const lookalike = await mw(
      mockContext("/api/internal/platform-speech/config/unsafe", "Bearer upgrade-token", undefined, "10.67.0.2"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(lookalike?.status).toBe(401);
  });

  it("delegates only exact collaboration WebSocket routes to their signed-proof verifier", async () => {
    const mw = authMiddleware("secret-token");
    const scopeId = "10000000-0000-4000-8000-000000000001";
    for (const suffix of ["events", "terminal"]) {
      let nextCalled = false;
      await mw(
        mockContext(
          `/ws/collaboration/scopes/${scopeId}/${suffix}`,
          undefined,
          undefined,
          undefined,
          { "x-real-ip": `10.66.1.${suffix === "events" ? "1" : "2"}` },
        ),
        async () => { nextCalled = true; },
      );
      expect(nextCalled).toBe(true);
    }

    let nextCalled = false;
    const unknown = await mw(
      mockContext(
        `/ws/collaboration/scopes/${scopeId}/unknown`,
        undefined,
        undefined,
        "10.66.1.3",
      ),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(unknown?.status).toBe(401);
  });

  it("does not share a collaboration quota across a platform transport peer", async () => {
    const mw = authMiddleware("secret-token");
    const testIp = "10.66.2.1";
    const path = "/api/collaboration/runtimes/vps:10000000-0000-4000-8000-000000000001/scopes/preflight";
    for (let i = 0; i < 121; i++) {
      let nextCalled = false;
      const result = await mw(
        mockContext(path, undefined, undefined, undefined, { "x-real-ip": testIp }),
        async () => { nextCalled = true; },
      );
      expect(nextCalled).toBe(true);
      expect(result?.status).not.toBe(429);
    }
  });

  it("cannot bypass signed terminal acceptance limits by rotating CF-Connecting-IP", async () => {
    const mw = authMiddleware("secret-token");
    const trustedProxyIp = "10.44.0.5";
    for (let i = 0; i < 64; i++) {
      let nextCalled = false;
      await mw(
        mockContext(
          "/api/internal/terminal-acceptance/run",
          undefined,
          undefined,
          undefined,
          { "x-real-ip": trustedProxyIp, "cf-connecting-ip": `198.51.100.${i + 1}` },
        ),
        async () => { nextCalled = true; },
      );
      expect(nextCalled).toBe(true);
    }

    let nextCalled = false;
    const result = await mw(
      mockContext(
        "/api/internal/terminal-acceptance/run",
        undefined,
        undefined,
        undefined,
        { "x-real-ip": trustedProxyIp, "cf-connecting-ip": "203.0.113.200" },
      ),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(429);
  });

  it("allows WebSocket path with correct token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(
      mockContext("/ws", "Bearer secret-token"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("rejects WebSocket path without token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    const result = await mw(mockContext("/ws"), async () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("returns error body on 401", async () => {
    const mw = authMiddleware("secret-token");
    const result = await mw(mockContext("/api/message"), async () => {});
    expect(result?.body).toHaveProperty("error");
  });

  it("allows Matrix appservice callbacks with route-scoped token auth", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(mockContext("/api/messages/appservice/whatsapp/events"), async () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
  });

  it("allows Hermes reply delivery only when a capability header is present", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(
      mockContext(
        "/api/messages/conversations/!room%3Amatrixos.local/reply",
        undefined,
        undefined,
        undefined,
        { "X-Matrix-OS-Hermes-Capability": "capability" },
      ),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);

    nextCalled = false;
    const result = await mw(
      mockContext("/api/messages/conversations/!room%3Amatrixos.local/reply"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("allows voice webhook without auth token", async () => {
    const mw = authMiddleware("secret-token", { webhookProviders: WEBHOOK_PROVIDERS });
    let nextCalled = false;
    await mw(mockContext("/voice/webhook/twilio"), async () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
  });

  it("rejects webhook for unregistered provider", async () => {
    const mw = authMiddleware("secret-token", { webhookProviders: WEBHOOK_PROVIDERS });
    let nextCalled = false;
    const result = await mw(mockContext("/voice/webhook/unknown"), async () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("allows WebSocket with query token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(
      mockContext("/ws/voice", undefined, "secret-token"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("rejects WebSocket with wrong query token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    const result = await mw(
      mockContext("/ws/voice", undefined, "wrong-token"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("rejects query-token auth on the retired /ws/terminal route", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    const result = await mw(
      mockContext("/ws/terminal", undefined, "secret-token", "10.0.0.1"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("allows /ws/terminal/tab with query token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(
      mockContext("/ws/terminal/tab", undefined, "secret-token", "10.0.0.1"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("allows /ws/terminal/herdr with query token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(
      mockContext("/ws/terminal/herdr", undefined, "secret-token", "10.0.0.1"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("rejects a query token on the Herdr list route", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    const result = await mw(
      mockContext("/api/terminal/herdr", undefined, "secret-token", "10.0.0.1"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("requires bearer auth for /ws/forward and rejects query-token fallback", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    const queryResult = await mw(
      mockContext("/ws/forward", undefined, "secret-token", "10.0.0.1"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(queryResult?.status).toBe(401);

    await mw(
      mockContext("/ws/forward", "Bearer secret-token", undefined, "10.0.0.1"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("allows canvas WebSocket paths with query token", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(
      mockContext("/api/canvases/cnv_0123456789abcdef/ws", undefined, "secret-token", "10.0.0.3"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("rejects REST endpoint with query token (only WS allowed)", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    const result = await mw(
      mockContext("/api/message", undefined, "secret-token", "10.0.0.2"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(401);
  });

  it("rate-limits webhook endpoint", async () => {
    const mw = authMiddleware("secret-token", { webhookProviders: WEBHOOK_PROVIDERS });
    const testIp = "10.99.99.99";
    // Exhaust the rate limiter for this IP
    for (let i = 0; i < 10; i++) {
      await mw(mockContext("/voice/webhook/twilio", undefined, undefined, testIp), async () => {});
    }
    let nextCalled = false;
    const result = await mw(
      mockContext("/voice/webhook/twilio", undefined, undefined, testIp),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(429);
  });

  it("allows integrations webhook without bearer token (HMAC handled downstream)", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;
    await mw(
      mockContext("/api/integrations/webhook/connected"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("allows internal upgrade requests to reach the route-scoped upgrade token check", async () => {
    const mw = authMiddleware(undefined);
    let nextCalled = false;
    await mw(
      mockContext("/api/internal/upgrade", "Bearer upgrade-token", undefined, "10.77.77.78"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("rate-limits internal upgrade requests before the route-scoped token check", async () => {
    const mw = authMiddleware(undefined);
    const testIp = "10.77.77.79";
    for (let i = 0; i < 10; i++) {
      await mw(
        mockContext("/api/internal/upgrade", "Bearer invalid-upgrade-token", undefined, testIp),
        async () => {},
      );
    }

    let nextCalled = false;
    const result = await mw(
      mockContext("/api/internal/upgrade", "Bearer invalid-upgrade-token", undefined, testIp),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(429);
  });

  it("rate-limits integrations webhook separately from auth failures", async () => {
    // The integrations webhook limiter is more permissive (120/min) than the
    // failed-auth limiter (10/min) because legit providers retry aggressively.
    // A burst from a single source IP must still eventually be throttled so
    // HMAC verification can't become a free DoS target. This test fires 121
    // webhook requests from one IP and verifies the last one gets 429.
    const mw = authMiddleware("secret-token");
    const testIp = "10.88.88.88";
    for (let i = 0; i < 120; i++) {
      await mw(
        mockContext("/api/integrations/webhook/connected", undefined, undefined, testIp),
        async () => {},
      );
    }
    let nextCalled = false;
    const result = await mw(
      mockContext("/api/integrations/webhook/connected", undefined, undefined, testIp),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(false);
    expect(result?.status).toBe(429);
  });

  it("isolates integrations webhook limiter from failed-auth limiter", async () => {
    // Fire 10 bad auth attempts to exhaust the failed-auth limiter for an IP,
    // then send a webhook request from that same IP -- it should pass because
    // the webhook limiter has its own counter.
    const mw = authMiddleware("secret-token");
    const testIp = "10.77.77.77";
    for (let i = 0; i < 11; i++) {
      await mw(
        mockContext("/api/message", "Bearer wrong", undefined, testIp),
        async () => {},
      );
    }
    let nextCalled = false;
    await mw(
      mockContext("/api/integrations/webhook/connected", undefined, undefined, testIp),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("falls back to x-forwarded-for when proxy IP headers are absent", async () => {
    const mw = authMiddleware("secret-token");
    const noisyIp = "198.51.100.10";
    for (let i = 0; i < 120; i++) {
      await mw(
        mockContext("/api/integrations/webhook/connected", undefined, undefined, noisyIp),
        async () => {},
      );
    }

    let nextCalled = false;
    await mw(
      mockContext("/api/integrations/webhook/connected", undefined, undefined, "198.51.100.11"),
      async () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);
  });

  it("does not double-decode already-decoded public paths", async () => {
    const mw = authMiddleware("secret-token");
    let nextCalled = false;

    await mw(
      mockContext("/voice/webhook/%2e%2e"),
      async () => { nextCalled = true; },
    );

    expect(nextCalled).toBe(false);
  });
});

// Integration tests share the module-level failed-auth rate limiter with the
// unit tests above (both resolve to the default 127.0.0.1 bucket when no IP
// header is set). Each negative-path test here pins a unique X-Forwarded-For
// so 401s here don't accumulate against 127.0.0.1 and flip to 429.
describe("authMiddleware app iframe exemption", () => {
  it("exempts /apps/* from bearer auth (calls next without principal)", async () => {
    const app = createTestApp();
    const res = await app.request("/apps/notes/index.html");
    expect(res.status).toBe(200);
  });

  it("exempts /apps/:slug/ root path", async () => {
    const app = createTestApp();
    const res = await app.request("/apps/calculator/");
    expect(res.status).toBe(200);
  });

  it("still requires bearer auth for /api/apps/:slug/manifest", async () => {
    const app = createTestApp();
    const res = await app.request("/api/apps/notes/manifest", {
      headers: { "X-Forwarded-For": "203.0.113.10" },
    });
    expect(res.status).toBe(401);

    const authedRes = await app.request("/api/apps/notes/manifest", {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(authedRes.status).toBe(200);
  });

  it("still requires bearer auth for /api/apps/:slug/session", async () => {
    const app = createTestApp();
    const res = await app.request("/api/apps/notes/session", {
      method: "POST",
      headers: { "X-Forwarded-For": "203.0.113.11" },
    });
    expect(res.status).toBe(401);
  });

  it("still requires bearer auth for /api/apps/:slug/session-token", async () => {
    const app = createTestApp();
    const res = await app.request("/api/apps/notes/session-token", {
      method: "POST",
      headers: { "X-Forwarded-For": "203.0.113.12" },
    });
    expect(res.status).toBe(401);
  });

  it("still requires bearer auth for /api/apps/:slug/ack", async () => {
    const app = createTestApp();
    const res = await app.request("/api/apps/notes/ack", {
      method: "POST",
      headers: { "X-Forwarded-For": "203.0.113.13" },
    });
    expect(res.status).toBe(401);
  });

  it("still requires bearer auth for non-/apps/* routes", async () => {
    const app = createTestApp();
    const res = await app.request("/api/conversations", {
      headers: { "X-Forwarded-For": "203.0.113.14" },
    });
    expect(res.status).toBe(401);
  });

  it("does not accidentally exempt /api/apps/ (only /apps/ prefix)", async () => {
    const app = createTestApp();
    const res = await app.request("/api/apps/notes/manifest", {
      headers: { "X-Forwarded-For": "203.0.113.14" },
    });
    expect(res.status).toBe(401);
  });
});

describe("authMiddleware request principal readiness", () => {
  it("allows a canvas WebSocket query-token path to read the configured request principal", async () => {
    process.env.MATRIX_USER_ID = "user_ws";
    try {
      const app = new Hono();
      app.use("*", authMiddleware(TEST_TOKEN));
      app.get("/api/canvases/:canvasId/ws", (c) => c.json(requireRequestPrincipal(c)));

      const res = await app.request(`/api/canvases/cnv_0123456789abcdef/ws?token=${TEST_TOKEN}`);

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ userId: "user_ws", source: "configured-container" });
    } finally {
      delete process.env.MATRIX_USER_ID;
    }
  });

  it("rejects a canvas WebSocket query-token path before principal resolution when token is missing", async () => {
    process.env.MATRIX_USER_ID = "user_ws";
    try {
      const app = new Hono();
      app.use("*", authMiddleware(TEST_TOKEN));
      app.get("/api/canvases/:canvasId/ws", (c) => c.json(requireRequestPrincipal(c)));

      const res = await app.request("/api/canvases/cnv_0123456789abcdef/ws");

      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
    } finally {
      delete process.env.MATRIX_USER_ID;
    }
  });

  it("maps missing auth-context readiness to a generic server error", async () => {
    const app = new Hono();
    app.get("/api/canvases/:canvasId/ws", (c) => {
      try {
        return c.json(requireRequestPrincipal(c));
      } catch (err: unknown) {
        if (!isRequestPrincipalError(err)) throw err;
        const mapped = mapRequestPrincipalError(err, "Gateway request failed");
        return c.json(mapped.body, mapped.status);
      }
    });

    const res = await app.request("/api/canvases/cnv_0123456789abcdef/ws");

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Gateway request failed" });
  });
});

describe("a request from an app signed in for a month (spec 2803)", () => {
  const scoped = (scope: string | undefined, method: string, path: string, token = TEST_TOKEN) => {
    const app = new Hono();
    app.use("*", authMiddleware(TEST_TOKEN));
    app.all("*", (c) => c.json({ ok: true }));
    return app.request(path, { method, headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "198.51.100.23", ...(scope === undefined ? {} : { "x-matrix-app-scope": scope }) } });
  };
  const SCOPE = "computers-and-chats";

  it.each([
    ["POST", "/api/terminal/run"], ["GET", "/api/chats?limit=100"], ["POST", "/api/chats/chat_a/turns"], ["GET", "/ws/forward"],
  ])("lets it through to its own routes: %s %s", async (method, path) => {
    expect((await scoped(SCOPE, method, path)).status).toBe(200);
  });

  it.each([
    ["GET", "/api/files/list"], ["GET", "/health"], ["GET", "/apps/notes/index.html"], ["DELETE", "/api/chats/chat_a"], ["POST", "/ws/forward"],
  ])("stops it at every other route, public ones included: %s %s", async (method, path) => {
    expect((await scoped(SCOPE, method, path)).status).toBe(403);
  });

  it("allows nothing for a scope it does not know, and never replaces the sign-in", async () => {
    expect((await scoped("everything", "POST", "/api/terminal/run")).status).toBe(403);
    expect((await scoped(SCOPE, "POST", "/api/terminal/run", "wrong")).status).toBe(401);
  });

  it("changes nothing without a scope", async () => {
    expect((await scoped(undefined, "GET", "/api/files/list")).status).toBe(200);
  });
});
