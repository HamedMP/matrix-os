import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type PlatformDB, insertUserMachine } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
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
});
