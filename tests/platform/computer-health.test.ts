import { afterEach, expect, it, vi } from "vitest";
import { sql } from "kysely";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { insertUserMachine } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

afterEach(() => vi.unstubAllGlobals());
it("reads only the selected owner's runtime and compares its installed and running versions", async () => {
  const db = await setupProxyRoutingTest();
  const apps: ReturnType<typeof createApp>[] = [];
  try {
    await insertUserMachine(db, { machineId: "build-fixture", clerkUserId: "user_alice", handle: "alice",
      runtimeSlot: "build", status: "running", hetznerServerId: 321, publicIPv4: "203.0.113.31",
      imageVersion: "stable", provisionedAt: "2026-12-01T10:00:00Z" });
    const runtime = { machineId: "build-fixture", runtimeSlot: "build", handle: "alice" };
    const info = { runtime, updateChannel: "beta", runningVersion: "v1", release: { version: "v2" } };
    const fetch = vi.fn().mockImplementation(async () => Response.json(info));
    vi.stubGlobal("fetch", fetch);
    const read = async (owner: string, runtimeSlot = "build") => {
      const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: "test-health-secret",
        clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: owner }) }),
        env: { MATRIX_FLAGS: "studio_v2,studio_v2_api" } });
      apps.push(app);
      return app.request("/api/v1/computers.health", { method: "POST",
        headers: { authorization: "Bearer clerk-session", "content-type": "application/json" },
        body: JSON.stringify({ runtimeSlot }) });
    };
    expect((await read("user_bob")).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
    expect(await (await read("user_alice")).json()).toMatchObject({ result: {
      runtimeSlot: "build", updateChannel: "beta", installedVersion: "v2", runningVersion: "v1",
      versionDrift: true, heartbeatAgeMs: null,
    } });
    expect(String(fetch.mock.calls[0]![0])).toBe("https://203.0.113.31:443/api/system/info");
    fetch.mockResolvedValueOnce(Response.json({ ...info, runtime: { ...runtime, runtimeSlot: "primary" } }));
    expect(await (await read("user_alice")).json()).toMatchObject({ result: {
      updateChannel: null, installedVersion: null, runningVersion: null, versionDrift: null,
    } });
    const slot = "owned-1234abcd";
    await insertUserMachine(db, { machineId: "offline-fixture", clerkUserId: "user_alice", handle: "alice",
      runtimeSlot: slot, substrate: "owned", provisioningClass: "owned", status: "enrolling",
      provisionedAt: "2026-12-01T10:00:00Z" });
    const observed = new Date(Date.now() - 15000);
    await sql`INSERT INTO owned_machine_links (machine_id,clerk_user_id,display_name,last_heartbeat_at)
      VALUES ('offline-fixture','user_alice','Laptop',${observed})`.execute(db.executor);
    const { result } = await (await read("user_alice", slot)).json();
    expect(result.heartbeatAgeMs).toBeGreaterThanOrEqual(15000);
    expect(result.heartbeatAgeMs).toBeLessThanOrEqual(Date.now() - observed.getTime());
    expect(result.versionDrift).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    for (const app of apps) await app.shutdownStore?.();
    await cleanupProxyRoutingTest(db);
  }
});
