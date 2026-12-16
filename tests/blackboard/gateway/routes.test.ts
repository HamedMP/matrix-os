// Spec 2797 → Security → Auth matrix; Gateway API → REST. Faults caught: a
// route that answers without an owner, with the flag off, or for another
// owner's view; a mutating route without a body limit; and internal errors or
// provider details reaching the client.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { BlackboardRepository } from "../../../packages/gateway/src/blackboard/repository.js";
import { BlackboardService } from "../../../packages/gateway/src/blackboard/service.js";
import { BlackboardSubscriptionHub } from "../../../packages/gateway/src/blackboard/subscriptions.js";
import { createBlackboardRoutes } from "../../../packages/gateway/src/blackboard/routes.js";
import { createBlockCatalog, viewValidator } from "../../../packages/gateway/src/blackboard/validate.js";
import { moneyView } from "../fixtures/money-view.js";

const OWNER = "user_a";

function spec() {
  const { id: _id, ...rest } = moneyView();
  return rest;
}

describe("blackboard routes", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: BlackboardRepository;
  let enabled: boolean;
  let user: string | null;
  let app: ReturnType<typeof createBlackboardRoutes>;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new BlackboardRepository(pglite.dialect, { validate: viewValidator(createBlockCatalog()) });
    await repository.bootstrap();
    enabled = true;
    user = OWNER;
    const service = new BlackboardService({ repository, catalog: createBlockCatalog(), hub: new BlackboardSubscriptionHub(), log: { warn: vi.fn() } });
    app = createBlackboardRoutes({
      service,
      gate: { isEnabled: async () => enabled },
      getUserId: () => {
        if (!user) throw new Error("missing user");
        return user;
      },
    });
  });

  afterEach(async () => {
    await repository.destroy();
  });

  const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const send = (method: string, body: unknown) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  async function createMoney(): Promise<string> {
    const response = await app.request("/views", json({ kind: "app", name: "Money", spec: spec() }));
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }

  it("returns 401 without an owner", async () => {
    user = null;
    expect((await app.request("/space")).status).toBe(401);
    expect((await app.request("/views", json({}))).status).toBe(401);
  });

  it("returns 404 for every route when the flag is off", async () => {
    const id = await createMoney();
    enabled = false;
    for (const [path, init] of [
      ["/space", undefined],
      ["/views", undefined],
      [`/views/${id}`, undefined],
      [`/views/${id}`, send("PATCH", { baseRevision: 1, mutationId: "m", ops: [], summary: "x" })],
      [`/views/${id}`, send("DELETE", { baseRevision: 1 })],
      ["/blocks", undefined],
    ] as const) {
      expect((await app.request(path, init)).status, path).toBe(404);
    }
  });

  it("creates the empty space on first read", async () => {
    const response = await app.request("/space");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ revision: 1, space: { home: null, views: [] } });
  });

  it("creates, reads, patches and deletes a view", async () => {
    const id = await createMoney();
    expect((await app.request(`/views/${id}`)).status).toBe(200);
    const patched = await app.request(`/views/${id}`, send("PATCH", { baseRevision: 1, mutationId: "m1", ops: [{ op: "replace", path: "/name", value: "Spending" }], summary: "Renamed" }));
    expect(await patched.json()).toEqual({ revision: 2 });
    expect((await app.request("/views")).status).toBe(200);
    expect((await app.request(`/views/${id}`, send("DELETE", { baseRevision: 2 }))).status).toBe(200);
    expect((await app.request(`/views/${id}`)).status).toBe(404);
  });

  it("returns 409 with the latest revision for a stale patch", async () => {
    const id = await createMoney();
    await app.request(`/views/${id}`, send("PATCH", { baseRevision: 1, mutationId: "m1", ops: [{ op: "replace", path: "/name", value: "A" }], summary: "A" }));
    const stale = await app.request(`/views/${id}`, send("PATCH", { baseRevision: 1, mutationId: "m2", ops: [{ op: "replace", path: "/name", value: "B" }], summary: "B" }));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "This view changed. Reload it and try again.", latestRevision: 2 });
  });

  it("refuses an invalid view with the rules it broke, and nothing internal", async () => {
    const response = await app.request("/views", json({ kind: "app", name: "Bad", spec: { ...spec(), root: { id: "n_root", type: "chart.nope" } } }));
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string; issues: Array<Record<string, unknown>> };
    expect(body.issues).toContainEqual(expect.objectContaining({ rule: "unknown-type", nodeId: "n_root" }));
    expect(Object.keys(body.issues[0]!).every((key) => ["rule", "nodeId", "message"].includes(key))).toBe(true);
  });

  it("validates path and query params at the boundary", async () => {
    expect((await app.request("/views/not-an-id")).status).toBe(400);
    expect((await app.request("/views?limit=9999")).status).toBe(400);
    expect((await app.request("/views/view_01JF9M4TAAAAAAAAAAAAAAAAAA/versions?limit=abc")).status).toBe(400);
  });

  it("never shows another owner's view", async () => {
    const id = await createMoney();
    user = "user_b";
    expect((await app.request(`/views/${id}`)).status).toBe(404);
    expect((await app.request(`/views/${id}`, send("DELETE", { baseRevision: 1 }))).status).toBe(404);
  });

  it("limits every mutating body, DELETE included", async () => {
    const id = await createMoney();
    const big = "x".repeat(300 * 1024);
    expect((await app.request("/views", json({ kind: "app", name: "Big", spec: { ...spec(), state: { big } } }))).status).toBe(413);
    expect((await app.request(`/views/${id}`, send("PATCH", { baseRevision: 1, mutationId: "m", ops: [{ op: "add", path: "/state/big", value: big.slice(0, 70 * 1024) }], summary: "x" }))).status).toBe(413);
    expect((await app.request(`/views/${id}`, send("DELETE", { baseRevision: 1, pad: "x".repeat(2048) }))).status).toBe(413);
    expect((await app.request("/space", send("PATCH", { baseRevision: 1, mutationId: "m", patch: { pad: big } }))).status).toBe(413);
  });

  it("restores, lists versions and forks", async () => {
    const id = await createMoney();
    await app.request(`/views/${id}`, send("PATCH", { baseRevision: 1, mutationId: "m1", ops: [{ op: "replace", path: "/name", value: "A" }], summary: "A" }));
    const restore = await app.request(`/views/${id}/restore`, json({ revision: 1, mutationId: "m_r" }));
    expect(await restore.json()).toEqual({ revision: 3 });
    const versions = (await (await app.request(`/views/${id}/versions?limit=10`)).json()) as Array<{ revision: number }>;
    expect(versions.map((version) => version.revision)).toEqual([3, 2, 1]);
    const fork = await app.request(`/views/${id}/fork`, json({ name: "Copy" }));
    expect(fork.status).toBe(201);
  });

  it("lists block manifests without code or schemas", async () => {
    const blocks = (await (await app.request("/blocks")).json()) as Array<Record<string, unknown>>;
    const stat = blocks.find((block) => block.type === "stat")!;
    expect(stat.binds).toEqual({ value: { kind: "any" } });
    expect(stat).not.toHaveProperty("props");
    expect(stat).not.toHaveProperty("examples");
  });

  it("answers an unexpected failure with a generic message", async () => {
    vi.spyOn(repository, "getOrCreateSpace").mockRejectedValueOnce(new Error("connect ECONNREFUSED 10.0.0.5:5432 password=hunter2"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await app.request("/space");
    expect(response.status).toBe(500);
    expect(await response.text()).not.toMatch(/ECONNREFUSED|10\.0\.0\.5|hunter2/);
    errors.mockRestore();
  });
});
