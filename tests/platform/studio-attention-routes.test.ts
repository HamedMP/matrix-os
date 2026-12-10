// WS-15 P1 on a19f8df91a: owner writes to Studio state (attention set/undo, layout patch/undo/reset) follow the same
// app-origin gate as computer management, so another site can't change them with the owner's cookie; the owner's
// Desktop session bearer and a same-origin cookie still work, and reads stay as they were.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

const SECRET = "platform-secret-123";
const FLAGS = { MATRIX_FLAGS: "studio_v2,studio_v2_api" };
let db: PlatformDB;

beforeEach(async () => { db = await setupProxyRoutingTest(); });
afterEach(async () => {
  const { clearPlatformOperationHandlers } = await import("../../packages/platform/src/public-api/operation-handlers.js");
  clearPlatformOperationHandlers();
  await cleanupProxyRoutingTest(db);
});

function app() {
  return createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: SECRET,
    clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: "user_alice" }) }),
    env: { ...process.env, ...FLAGS },
  } as never);
}

async function origins() {
  const { appOrigin } = await import("../../packages/platform/src/origins.js");
  return appOrigin({ ...process.env, ...FLAGS });
}

const chat = { kind: "chat", computerId: "local", chatId: "c1" };

describe("Studio owner writes on the mounted platform route", () => {
  it("refuses cross-origin cookie attention writes and accepts the app origin and the Desktop bearer", async () => {
    const { startStudioAttention } = await import("../../packages/platform/src/studio-attention/startup.js");
    const repository = startStudioAttention(db);
    const target = app();
    const origin = await origins();
    const post = (op: string, headers: Record<string, string>, body: unknown) => target.request(`/api/v1/${op}`, {
      method: "POST", headers: { host: "app.matrix-os.com", "content-type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    const crossSite = { cookie: "__session=test", origin: "https://other.example", "sec-fetch-site": "cross-site" };
    const sameSite = { cookie: "__session=test", origin, "sec-fetch-site": "same-origin" };

    expect((await post("studio.attention.set", crossSite, { item: chat, action: { type: "archive" } })).status).toBe(403);
    expect(await repository.get("user_alice", [chat as never])).toEqual([]);
    expect((await post("studio.attention.set", { cookie: "__session=test" }, { item: chat, action: { type: "archive" } })).status).toBe(403);

    const archived = await post("studio.attention.set", sameSite, { item: chat, action: { type: "archive" } });
    expect(archived.status).toBe(200);
    const { result } = await archived.json() as { result: { eventId: string } };
    expect((await post("studio.attention.undo", crossSite, { eventId: result.eventId })).status).toBe(403);
    expect((await post("studio.attention.undo", { authorization: "Bearer clerk-session" }, { eventId: result.eventId })).status).toBe(200);
    expect(await repository.get("user_alice", [chat as never])).toMatchObject([{ archivedAt: null, revision: 2 }]);

    // Reads keep the cookie path.
    expect((await post("studio.attention.counts", { cookie: "__session=test" }, {})).status).toBe(200);
  });

  it("refuses cross-origin cookie layout writes and accepts the app origin and the Desktop bearer", async () => {
    const { startStudioUi } = await import("../../packages/platform/src/studio-ui/startup.js");
    startStudioUi(db);
    const target = app();
    const origin = await origins();
    const post = (op: string, headers: Record<string, string>, body: unknown) => target.request(`/api/v1/${op}`, {
      method: "POST", headers: { host: "app.matrix-os.com", "content-type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    const crossSite = { cookie: "__session=test", origin: "https://other.example", "sec-fetch-site": "cross-site" };
    for (const [op, body] of [
      ["studio.ui.patch", { surface: "tabs", baseRevision: 0, patch: { pinned: ["chat:a"] } }],
      ["studio.ui.undo", { surface: "tabs", baseRevision: 0 }],
      ["studio.ui.reset", { surface: "tabs", baseRevision: 0 }],
    ] as const) {
      expect((await post(op, crossSite, body)).status).toBe(403);
    }
    const patched = await post("studio.ui.patch", { cookie: "__session=test", origin, "sec-fetch-site": "same-origin" }, { surface: "tabs", baseRevision: 0, patch: { pinned: ["chat:a"] } });
    expect(patched.status).toBe(200);
    expect((await post("studio.ui.reset", { authorization: "Bearer clerk-session" }, { surface: "tabs", baseRevision: 1 })).status).toBe(200);
    expect((await post("studio.ui.get", { cookie: "__session=test" }, { surface: "tabs" })).status).toBe(200);
  });
});
