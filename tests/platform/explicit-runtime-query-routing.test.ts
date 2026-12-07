import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { type PlatformDB, deleteContainer, insertUserMachine, updateUserMachine } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

const PRIMARY_IP = "203.0.113.41";
const REVIEW_IP = "203.0.113.42";
const REVIEW_MACHINE_ID = "9f05824c-8d0a-4d83-9cb4-b312d43ff201";
let db: PlatformDB;
const removeReview = () => updateUserMachine(db, REVIEW_MACHINE_ID, { status: "deleted", deletedAt: "2026-12-07T09:00:00.000Z" });

beforeEach(async () => {
  db = await setupProxyRoutingTest();
  await deleteContainer(db, "alice");
  for (const [machineId, runtimeSlot, publicIPv4, hetznerServerId] of [
    ["9f05824c-8d0a-4d83-9cb4-b312d43ff200", "primary", PRIMARY_IP, 123500],
    [REVIEW_MACHINE_ID, "review", REVIEW_IP, 123501],
  ] as const) {
    await insertUserMachine(db, {
      machineId, clerkUserId: "user_alice", handle: "alice", runtimeSlot, status: "running", hetznerServerId,
      publicIPv4, imageVersion: "matrix-os-host-2026.12.01-1", serverType: "cpx22", provisionedAt: "2026-12-01T12:00:00.000Z",
    });
  }
});
afterEach(async () => {
  await cleanupProxyRoutingTest(db);
});

function request(path: string) {
  const app = createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: "platform-secret-123",
    clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: "user_alice" }) }),
  });
  return app.request(path, { headers: { host: "app.matrix-os.com", authorization: "Bearer clerk-session" } });
}

it("routes a root API request that names its computer with ?runtime= to that computer", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ availability: "ready" }));
  const res = await request("/api/messages/bridge/status?runtime=review");
  expect(res.status).toBe(200);
  expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`https://${REVIEW_IP}:443/api/messages/bridge/status`);
});

it("refuses a root API request whose ?runtime= computer was removed instead of reaching the primary", async () => {
  await removeReview();
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ availability: "ready" }));
  const res = await request("/api/messages/bridge/status?runtime=review");
  expect(res.status).toBe(410);
  expect(await res.json()).toEqual({ error: "Matrix computer unavailable", code: "machine_unavailable" });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("still lands a root page load on the primary when its ?runtime= computer was removed", async () => {
  await removeReview();
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("primary"));
  const res = await request("/?runtime=review");
  expect(res.status).toBe(200);
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`https://${PRIMARY_IP}:443/`);
});
