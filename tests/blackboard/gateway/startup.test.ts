// Spec 2797 → Integration wiring → Startup and shutdown. Faults caught: routes
// mounted before storage is ready, a half-started module leaving live routes,
// timers or subscribers outliving shutdown, and the module closing a database
// pool it does not own.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import { Kysely } from "kysely";
import { BlackboardRepository } from "../../../packages/gateway/src/blackboard/repository.js";
import { startBlackboard } from "../../../packages/gateway/src/blackboard/startup.js";
import { moneyView } from "../fixtures/money-view.js";

const stubUpgrade = (() => () => new Response("ws")) as never;

async function pgliteKysely() {
  const pglite = await KyselyPGlite.create();
  return new Kysely<any>({ dialect: pglite.dialect });
}

function context(kysely: Kysely<any> | null) {
  const app = new Hono();
  const warn = vi.fn();
  return {
    app,
    warn,
    options: {
      app,
      upgradeWebSocket: stubUpgrade,
      kysely,
      homePath: "/tmp/does-not-matter",
      ownerId: "user_a",
      getUserId: () => "user_a",
      env: { MATRIX_BLACKBOARD: "1" },
      log: { warn, error: vi.fn() },
    },
  };
}

describe("startBlackboard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("skips the module and mounts nothing without an owner database", async () => {
    const { app, options, warn } = context(null);
    expect(await startBlackboard(options)).toBeNull();
    expect((await app.request("/api/blackboard/space")).status).toBe(404);
    expect(warn).toHaveBeenCalled();
  });

  it("mounts nothing when storage fails to start", async () => {
    const { app, options } = context(await pgliteKysely());
    vi.spyOn(BlackboardRepository.prototype, "bootstrap").mockRejectedValueOnce(new Error("disk full"));
    expect(await startBlackboard(options)).toBeNull();
    expect((await app.request("/api/blackboard/space")).status).toBe(404);
  });

  it("mounts the routes once storage is ready", async () => {
    const { app, options } = context(await pgliteKysely());
    const handle = await startBlackboard(options);
    expect(handle).not.toBeNull();
    expect((await app.request("/api/blackboard/space")).status).toBe(200);
    await handle!.close();
  });

  it("clears its timers on close and never closes the shared pool", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const kysely = await pgliteKysely();
    const destroy = vi.spyOn(kysely, "destroy");
    const before = vi.getTimerCount();
    const { options } = context(kysely);
    const handle = await startBlackboard(options);
    expect(vi.getTimerCount()).toBeGreaterThan(before);
    await handle!.close();
    expect(vi.getTimerCount()).toBe(before);
    expect(destroy).not.toHaveBeenCalled();
  });

  it("serves view data through the App OS operations it was given, for machine owners only", async () => {
    const { app, options } = context(await pgliteKysely());
    let user = "user_a";
    const find = vi.fn(async () => [{ id: "e1", date: "2026-12-01", merchant: "Cafe", amount: 4, category: "food" }]);
    const handle = await startBlackboard({
      ...options, getUserId: () => user, getPrincipal: () => ({ userId: user, source: "jwt" }), machineOwners: ["user_a"],
      ops: { db: { find, count: vi.fn(), insert: vi.fn(), update: vi.fn(), delete: vi.fn() } as never },
    });
    const { id: _id, ...spec } = moneyView();
    const request = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const created = await request("/api/blackboard/views", { kind: "app", name: "Money", spec });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const data = await request(`/api/blackboard/views/${id}/data`, { sources: ["byCategory"] });
    expect(await data.json()).toEqual({ byCategory: { ok: true, data: [{ category: "food", amount: 4 }] } });
    user = "user_b";
    const theirs = await request("/api/blackboard/views", { kind: "app", name: "Money", spec });
    const other = ((await theirs.json()) as { id: string }).id;
    const refused = await request(`/api/blackboard/views/${other}/data`, { sources: ["spend"] });
    expect(((await refused.json()) as Record<string, { error: { code: string } }>).spend!.error.code).toBe("denied");
    expect(find).toHaveBeenCalledTimes(1);
    await handle!.close();
  });
});

