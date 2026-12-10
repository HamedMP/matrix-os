import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { createHarnessHomeResource } from "../../packages/gateway/src/lifecycle/harness-home.js";
import { registerStudioLifecycleRoutes } from "../../packages/gateway/src/lifecycle/register.js";

const route = "/api/studio/harness-home";
const runtime = { machineId: "matrix_node_a", runtimeSlot: "owned-node-a" };
const ownerId = "owner_fixture";
let ownerDb: Kysely<unknown>;
beforeEach(async () => { ownerDb = new Kysely({ dialect: (await KyselyPGlite.create()).dialect }); });
afterEach(async () => { await ownerDb.destroy(); });

function fixture(options: Partial<Parameters<typeof createHarnessHomeResource>[0]> = {}) {
  const supportsNativeHome = vi.fn(async () => true);
  const settings = createHarnessHomeResource({
    ownerDb, runtimeOwnerId: ownerId, runtimeIdentity: () => runtime, supportsNativeHome,
    env: { MATRIX_FLAGS: "studio_v2,studio_v2_lifecycle" },
    getOwnerId: (c) => c.req.header("x-test-owner") ?? null,
    isInteractiveOwner: (c) => c.req.header("x-test-agent") !== "1", ...options,
  });
  const app = new Hono().route("/", settings.routes);
  const request = (method: "GET" | "PUT", body?: unknown, headers: HeadersInit = {}) =>
    app.request(route, {
      method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { "content-type": "application/json", "x-test-owner": ownerId, ...headers },
    });
  return { request, settings, supportsNativeHome };
}
const nativeTarget = (changes = {}) => ({
  [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader({ ownerId, ...runtime, ...changes }),
});

describe("native harness home settings on the selected computer", () => {
  it("defaults to native, persists an explicit opt-out, and keeps independent computers and slots", async () => {
    const first = fixture();
    expect(await (await first.request("GET")).json()).toEqual({ revision: 0, supported: true, useMyHomeFolder: true });
    const written = await first.request("PUT", { baseRevision: 0, useMyHomeFolder: false }, nativeTarget());
    expect(written.status).toBe(200);
    expect(written.headers.get("cache-control")).toBe("no-store");
    const optedOut = { revision: 1, supported: true, useMyHomeFolder: false };
    expect(await written.json()).toEqual(optedOut);
    expect(await (await fixture().request("GET")).json()).toEqual(optedOut);
    expect(await first.settings.read()).toEqual(optedOut);
    for (const change of [{ machineId: "matrix_node_b" }, { runtimeSlot: "other-slot" }]) {
      const peer = fixture({ runtimeIdentity: () => ({ ...runtime, ...change }) });
      expect(await (await peer.request("GET")).json()).toEqual({ revision: 0, supported: true, useMyHomeFolder: true });
    }
  });

  it("does not grant access or inspect capability for a missing, foreign or delegated principal", async () => {
    const f = fixture();
    const missing = await f.request("GET", undefined, { "x-test-owner": "" });
    expect(missing.status).toBe(401);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect((await f.request("GET", undefined, { "x-test-owner": "other_owner" })).status).toBe(403);
    expect((await f.request("GET", undefined, { "x-test-agent": "1" })).status).toBe(403);
    expect(f.supportsNativeHome).not.toHaveBeenCalled();
  });

  it("requires a correct mutation target and accepts no client home path", async () => {
    const f = fixture();
    const body = { baseRevision: 0, useMyHomeFolder: false };
    expect((await f.request("PUT", body)).status).toBe(400);
    for (const change of [{ ownerId: "other_owner" }, { machineId: "other_machine" }, { runtimeSlot: "wrong_slot" }]) {
      expect((await f.request("PUT", body, nativeTarget(change))).status).toBe(409);
    }
    expect((await f.request("PUT", { ...body, home: "/outside" }, nativeTarget())).status).toBe(400);
    expect((await f.request("PUT", { ...body, extra: "x".repeat(1100) }, nativeTarget())).status).toBe(413);
    expect(await f.settings.read()).toEqual({ revision: 0, supported: true, useMyHomeFolder: true });
  });

  it("returns the winning revision under a concurrent write and refuses replay", async () => {
    const first = fixture();
    const second = fixture();
    const updates = await Promise.all([
      first.request("PUT", { baseRevision: 0, useMyHomeFolder: false }, nativeTarget()),
      second.request("PUT", { baseRevision: 0, useMyHomeFolder: true }, nativeTarget()),
    ]);
    expect(updates.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await updates.find((res) => res.status === 409)!.json()).toEqual({ error: "revision_conflict", currentRevision: 1 });
    const next = await first.request("PUT", { baseRevision: 1, useMyHomeFolder: false }, nativeTarget());
    expect((await next.json()).revision).toBe(2);
    const stale = await second.request("PUT", { baseRevision: 1, useMyHomeFolder: true }, nativeTarget());
    expect(await stale.json()).toEqual({ error: "revision_conflict", currentRevision: 2 });
  });

  it("leaves unsupported computers read-only and refuses without required runtime identity", async () => {
    const unsupported = fixture({ supportsNativeHome: async () => false });
    expect(await (await unsupported.request("GET")).json()).toEqual({ revision: 0, supported: false, useMyHomeFolder: false });
    expect((await unsupported.request("PUT", { baseRevision: 0, useMyHomeFolder: true }, nativeTarget())).status).toBe(503);
    const noMachine = fixture({ runtimeIdentity: () => ({ ...runtime, machineId: null }) });
    expect((await noMachine.request("GET")).status).toBe(503);
    const off = fixture({ env: { MATRIX_FLAGS: "-studio_v2_lifecycle" } });
    expect((await off.request("GET")).status).toBe(503);
    expect(off.supportsNativeHome).not.toHaveBeenCalled();
  });

  it("mounts the selected runtime route and provides only the chosen home to the private consumer", async () => {
    const app = new Hono();
    let nodeCapabilityReady = true;
    const mounted = registerStudioLifecycleRoutes(app, {
      ownerDb, homePath: "/matrix-data", runtimeOwnerId: ownerId,
      getOwnerId: () => ownerId, isInteractiveOwner: () => true,
      env: { MATRIX_FLAGS: "studio_v2,studio_v2_lifecycle", MATRIX_MACHINE_ID: runtime.machineId,
        MATRIX_RUNTIME_SLOT: runtime.runtimeSlot },
      nativeHarnessHomes: async () => nodeCapabilityReady ? { native: "/os-home", managed: "/managed-home" } : null,
    });
    try {
      expect(await mounted.harnessHome.resolve()).toEqual({ state: "ready", home: "/os-home", revision: 0 });
      const saved = await app.request(route, {
        method: "PUT", headers: { "content-type": "application/json", ...nativeTarget() },
        body: JSON.stringify({ baseRevision: 0, useMyHomeFolder: false }),
      });
      expect(await saved.json()).toEqual({ revision: 1, supported: true, useMyHomeFolder: false });
      expect(await mounted.harnessHome.resolve()).toEqual({ state: "ready", home: "/managed-home", revision: 1 });
      nodeCapabilityReady = false;
      expect(await mounted.harnessHome.resolve()).toEqual({ state: "unavailable" });
    } finally { mounted.close(); }
  });
});
