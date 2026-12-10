import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type PlatformDB, insertUserMachine } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { createTestPlatformDb } from "./native-platform-db-test-helper.js";
import { cleanupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

// Fault: the platform stamped every customer-runtime `/_next/static/*` response
// `private, max-age=31536000, immutable`, including 404/5xx. A chunk that failed
// once (runtime first boot, wake, or restart) stayed failed across the shell's
// guarded reload, so a new user's sign-up page never recovered (ENG-520).
describe("customer runtime Next chunk failures", () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await insertUserMachine(db, {
      machineId: "machine-alice",
      clerkUserId: "user_alice",
      handle: "alice",
      hetznerServerId: 123,
      publicIPv4: "203.0.113.11",
      status: "running",
      imageVersion: "matrix-os-host-dev",
      provisionedAt: "2026-05-06T00:00:00.000Z",
    });
  });

  afterEach(async () => {
    await cleanupProxyRoutingTest(db);
  });

  function requestChunk(upstream: Response) {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(upstream);
    const app = createApp({
      db,
      orchestrator: stubOrchestrator(),
      clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: "user_alice" }) }),
      platformSecret: "platform-secret-123",
    });
    const response = app.request("/_next/static/chunks/app/page-cdf816dfe3eaf563.js", {
      headers: { host: "app.matrix-os.com", authorization: "Bearer clerk-session-jwt" },
    });
    return { fetchMock, response };
  }

  it.each([404, 502, 503])("never lets the browser keep a %i chunk response", async (status) => {
    const { fetchMock, response } = requestChunk(
      new Response("missing", { status, headers: { "content-type": "text/plain" } }),
    );
    const res = await response;

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://203.0.113.11:443/_next/static/chunks/app/page-cdf816dfe3eaf563.js",
    );
    expect(res.status).toBe(status);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("cdn-cache-control")).toBe("no-store");
    expect(res.headers.get("cloudflare-cdn-cache-control")).toBe("no-store");
  });

  it("keeps the one-year immutable browser cache for a served chunk", async () => {
    const { response } = requestChunk(
      new Response("chunk", { status: 200, headers: { "content-type": "application/javascript" } }),
    );
    const res = await response;

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  });
});
