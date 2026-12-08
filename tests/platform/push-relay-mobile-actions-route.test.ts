import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type PlatformDB, insertUserMachine } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { createMobileActionRelayAdmission } from "../../packages/platform/src/mobile-action-relay.js";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { createTestPlatformDb } from "./native-platform-db-test-helper.js";
import { cleanupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

describe("platform routes push actions to the computer without Clerk (spec 2794 §6)", () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await insertUserMachine(db, {
      machineId: "9f05824c-8d0a-4d83-9cb4-b312d43ff141",
      clerkUserId: "user_alice",
      handle: "alice",
      runtimeSlot: "primary",
      status: "running",
      hetznerServerId: 123485,
      publicIPv4: "203.0.113.35",
      imageVersion: "v082-login-shell-8935a7cd",
      provisionedAt: "2026-05-25T11:23:51.076Z",
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupProxyRoutingTest(db);
  });

  function app() {
    return createApp({
      db,
      orchestrator: stubOrchestrator(),
      clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockRejectedValue(new Error("no session")) }),
      platformSecret: "platform-secret-123",
    });
  }

  it("forwards POST /vm/<handle>/api/mobile/actions with no credentials attached", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ result: "applied" }), { status: 200, headers: { "content-type": "application/json" } }));
    const res = await app().request("/vm/alice/api/mobile/actions", {
      method: "POST",
      headers: { host: "app.matrix-os.com", "content-type": "application/json" },
      body: JSON.stringify({ token: "A".repeat(43) }),
    });
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://203.0.113.35:443/api/mobile/actions");
    const headers = init?.headers as Headers;
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("x-platform-user-id")).toBeNull();
    expect(headers.get("x-platform-verified")).toBeNull();
  });

  it("does not open any other gateway path or method without a session", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("unexpected", { status: 200 }));
    const other = await app().request("/vm/alice/api/mobile/devices/capabilities", { method: "PUT", headers: { host: "app.matrix-os.com" }, body: "{}" });
    const get = await app().request("/vm/alice/api/mobile/actions", { headers: { host: "app.matrix-os.com" } });
    expect(other.status).not.toBe(200);
    // A GET falls through to the signed-out shell: nothing reaches the computer.
    expect(fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes("203.0.113.35"))).toEqual([]);
  });

  const applied = async () => new Response(JSON.stringify({ result: "applied" }), { status: 200, headers: { "content-type": "application/json" } });
  const reachedComputer = (fetchMock: { mock: { calls: unknown[][] } }) => fetchMock.mock.calls.filter((call) => String(call[0]).includes("203.0.113.35")).length;
  // About the size of a real action: token, decision, request id, time and proof.
  const actionBody = JSON.stringify({ token: "A".repeat(43), decision: "approve", clientRequestId: "0b0e7a52-7d0c-4a5e-9d0e-0c6f1c1f5a11", issuedAt: 1_780_000_000_000, proof: "B".repeat(43) });
  function relay(application: ReturnType<typeof app>, over: { body?: BodyInit; headers?: Record<string, string>; path?: string } = {}) {
    return application.request(over.path ?? "/vm/alice/api/mobile/actions", {
      method: "POST",
      headers: { host: "app.matrix-os.com", "content-type": "application/json", ...over.headers },
      body: over.body ?? actionBody,
      duplex: "half",
    } as RequestInit);
  }

  it("refuses a body over 1 KiB without reading it whole or reaching the computer (Codex P1-2)", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(applied);
    const application = app();
    const big = await relay(application, { body: JSON.stringify({ token: "A".repeat(43), pad: "x".repeat(2048) }) });
    expect(big.status).toBe(400);
    expect(await big.json()).toEqual({ error: "invalid_request" });
    // A 2 MiB body with no Content-Length: the platform stops reading soon after the first kibibyte.
    let chunks = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks += 1;
        if (chunks > 4096) controller.close();
        else controller.enqueue(new Uint8Array(512).fill(120));
      },
    });
    const streamed = await relay(application, { body: endless, path: "/vm/alice/~runtime/primary/api/mobile/actions" });
    expect(streamed.status).toBe(400);
    expect(chunks).toBeLessThan(16);
    expect(reachedComputer(fetchMock)).toBe(0);
    // A real action is far under the cap and still goes through.
    expect((await relay(application)).status).toBe(200);
    expect(reachedComputer(fetchMock)).toBe(1);
  });

  it("lets one source send 60 actions a minute; the 61st gets 429 and never reaches the computer (Codex P1-2)", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(applied);
    const application = app();
    const statuses: number[] = [];
    for (let i = 0; i < 60; i += 1) statuses.push((await relay(application)).status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(60);
    const limited = await relay(application);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
    // A forwarding header the platform has no reason to trust is not a new source.
    expect((await relay(application, { headers: { "x-forwarded-for": "198.51.100.99" } })).status).toBe(429);
    expect(reachedComputer(fetchMock)).toBe(60);
    // Only the push-action relay is limited: the same source still gets its usual answers elsewhere.
    const other = await application.request("/vm/alice/api/mobile/devices/capabilities", { method: "PUT", headers: { host: "app.matrix-os.com" }, body: "{}" });
    const get = await application.request("/vm/alice/api/mobile/actions", { headers: { host: "app.matrix-os.com" } });
    expect(other.status).not.toBe(429);
    expect(get.status).not.toBe(429);
  }, 60_000);
});

describe("push-action relay admission (Codex P1-2)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  function guarded() {
    const application = new Hono();
    application.use("*", createMobileActionRelayAdmission({ edgeSecret: undefined }));
    application.all("*", async (c) => c.json({ bytes: (await c.req.arrayBuffer()).byteLength }));
    return application;
  }
  const post = (application: Hono, path: string, bytes: number, headers: Record<string, string> = {}) =>
    application.request(path, { method: "POST", headers, body: new Uint8Array(bytes) });

  it("caps only the relay path, in both of its forms, at exactly 1 KiB", async () => {
    const application = guarded();
    expect(await (await post(application, "/vm/alice/api/mobile/actions", 1024)).json()).toEqual({ bytes: 1024 });
    expect((await post(application, "/vm/alice/api/mobile/actions", 1025)).status).toBe(400);
    expect((await post(application, "/vm/alice/~runtime/primary/api/mobile/actions", 1025)).status).toBe(400);
    // Other paths and methods keep the session proxy's own limits.
    for (const path of ["/api/mobile/actions", "/vm/alice/api/mobile/actions/extra", "/vm/alice/api/chats", "/vm/alice/api/mobile/devices/capabilities"]) {
      expect(await (await post(application, path, 4096)).json()).toEqual({ bytes: 4096 });
    }
    expect((await application.request("/vm/alice/api/mobile/actions", { method: "PUT", body: new Uint8Array(4096) })).status).toBe(200);
  });

  it("counts each source on its own, starts again after a minute, and never limits other paths", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Behind Cloud Run the client is the address before the load balancer's.
    vi.stubEnv("K_SERVICE", "platform");
    const application = guarded();
    const from = (address: string) => ({ "x-forwarded-for": `${address}, 10.0.0.1` });
    for (let i = 0; i < 60; i += 1) expect((await post(application, "/vm/alice/api/mobile/actions", 300, from("198.51.100.7"))).status).toBe(200);
    const limited = await post(application, "/vm/bob/api/mobile/actions", 300, from("198.51.100.7"));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
    expect((await post(application, "/vm/alice/api/mobile/actions", 300, from("198.51.100.8"))).status).toBe(200);
    expect((await post(application, "/vm/alice/api/chats", 300, from("198.51.100.7"))).status).toBe(200);
    vi.advanceTimersByTime(60_000);
    expect((await post(application, "/vm/alice/api/mobile/actions", 300, from("198.51.100.7"))).status).toBe(200);
  });
});
