// Slice routes: POST /views/:id/data and POST /compose. Faults caught: a data
// call reaching routes other than the registered ones, a failed compose
// returning provider details, and compose turns piling up for one owner.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import type { Context } from "hono";
import { BlackboardRepository } from "../../../packages/gateway/src/blackboard/repository.js";
import { BlackboardService } from "../../../packages/gateway/src/blackboard/service.js";
import { BlackboardSubscriptionHub } from "../../../packages/gateway/src/blackboard/subscriptions.js";
import { createBlackboardRoutes } from "../../../packages/gateway/src/blackboard/routes.js";
import { createBlockCatalog, viewValidator } from "../../../packages/gateway/src/blackboard/validate.js";

const catalog = createBlockCatalog();
const reply = JSON.stringify({
  name: "Apps",
  kind: "app",
  summary: "Your apps",
  sources: { apps: { op: "apps.list" } },
  root: { id: "n_root", type: "layout.stack", children: [{ id: "n_count", type: "stat", props: { label: "Apps installed" }, bind: { value: "apps | count" } }] },
});
const MANAGED = { harnessId: "matrix_ai", accountId: null, accessSourceId: "matrix_cloudflare", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1017" };
const MANAGED_ROUTES = { routes: [{ ...MANAGED, displayName: "Matrix AI", availability: "available", readiness: "ready", reason: null }], defaultRoute: null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("blackboard data and compose routes", () => {
  let repository: BlackboardRepository;
  let internalFetch: ReturnType<typeof vi.fn>;
  let app: ReturnType<typeof createBlackboardRoutes>;

  beforeEach(async () => {
    repository = new BlackboardRepository((await KyselyPGlite.create()).dialect, { validate: viewValidator(catalog) });
    await repository.bootstrap();
    internalFetch = vi.fn(async (_c: Context, path: string) => {
      if (path === "/api/bridge/ai") return json({ text: reply });
      if (path === "/api/bridge/ai/routes?app=blackboard") return json(MANAGED_ROUTES);
      if (path === "/api/apps") return json([{ slug: "notes", name: "Notes" }, { slug: "tasks", name: "Tasks" }]);
      return json({ chats: [], agents: [] });
    });
    const service = new BlackboardService({ repository, catalog, hub: new BlackboardSubscriptionHub(), log: { warn: vi.fn() } });
    app = createBlackboardRoutes({ service, gate: { isEnabled: async () => true }, getUserId: () => "user_a", internalFetch });
  });

  afterEach(async () => {
    await repository.destroy();
  });

  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  /** Starts a turn and polls it to its end, as the shell does behind the 30 s platform proxy. */
  const compose = async (text: string) => {
    const started = await post("/compose", { text });
    if (started.status !== 202) return { status: started.status, body: (await started.json()) as Record<string, unknown> };
    const { turnId } = (await started.json()) as { turnId: string };
    for (;;) {
      const polled = (await (await app.request(`/compose/${turnId}`)).json()) as Record<string, unknown>;
      if (polled.status !== "running") return { status: 200, body: polled };
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  it("composes a view from the owner's words through the owner's AI route", async () => {
    const { body: turn } = await compose("show my apps");
    expect(turn).toMatchObject({ status: "done", summary: "Your apps" });
    const viewId = turn.viewId as string;
    const aiCall = internalFetch.mock.calls.find(([, path]) => path === "/api/bridge/ai")!;
    expect(JSON.parse(aiCall[2].body)).toEqual({ app: "blackboard", prompt: expect.any(String), route: MANAGED });
    const data = await post(`/views/${viewId}/data`, {});
    expect(await data.json()).toEqual({ results: { apps: { rows: [{ slug: "notes", name: "Notes" }, { slug: "tasks", name: "Tasks" }] } } });
  });

  it("answers a failed compose with a fixed message and the rules, not the model's words", async () => {
    internalFetch.mockImplementation(async (_c: Context, path: string) => (path === "/api/bridge/ai" ? json({ text: "I refuse. Internal route db://secret" }) : path.startsWith("/api/bridge/ai/routes") ? json(MANAGED_ROUTES) : json([])));
    const { body: turn } = await compose("show my apps");
    expect(turn.status).toBe("failed");
    expect(JSON.stringify(turn)).not.toMatch(/refuse|secret/);
  });

  it("tells the owner when their AI route is not reachable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    internalFetch.mockImplementation(async (_c: Context, path: string) => (path === "/api/bridge/ai" ? json({ error: "App AI access denied" }, 403) : path.startsWith("/api/bridge/ai/routes") ? json(MANAGED_ROUTES) : json([])));
    const { body: turn } = await compose("show my apps");
    expect(turn).toMatchObject({ status: "failed", error: expect.stringMatching(/AI providers in Settings/) });
    warn.mockRestore();
  });

  it("refuses a second turn while one is running", async () => {
    let release!: () => void;
    internalFetch.mockImplementation(async (_c: Context, path: string) => {
      if (path === "/api/bridge/ai") {
        await new Promise<void>((resolve) => { release = resolve; });
        return json({ text: reply });
      }
      return path.startsWith("/api/bridge/ai/routes") ? json(MANAGED_ROUTES) : json([]);
    });
    const first = compose("show my apps");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const second = await post("/compose", { text: "again" });
    expect(second.status).toBe(429);
    release();
    expect((await first).body.status).toBe("done");
  });

  it("answers the start at once, before the model has replied", async () => {
    let release!: () => void;
    internalFetch.mockImplementation(async (_c: Context, path: string) => {
      if (path === "/api/bridge/ai") {
        await new Promise<void>((resolve) => { release = resolve; });
        return json({ text: reply });
      }
      return path.startsWith("/api/bridge/ai/routes") ? json(MANAGED_ROUTES) : json([]);
    });
    const started = await post("/compose", { text: "show my apps" });
    expect(started.status).toBe(202);
    const { turnId } = (await started.json()) as { turnId: string };
    expect(await (await app.request(`/compose/${turnId}`)).json()).toEqual({ status: "running" });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release();
    await vi.waitFor(async () => expect(((await (await app.request(`/compose/${turnId}`)).json()) as { status: string }).status).toBe("done"));
  });

  it("keeps a turn private to its owner and refuses malformed turn ids", async () => {
    const started = await post("/compose", { text: "show my apps" });
    const { turnId } = (await started.json()) as { turnId: string };
    const other = createBlackboardRoutes({ service: new BlackboardService({ repository, catalog, hub: new BlackboardSubscriptionHub(), log: { warn: vi.fn() } }), gate: { isEnabled: async () => true }, getUserId: () => "user_b", internalFetch });
    expect((await other.request(`/compose/${turnId}`)).status).toBe(404);
    expect((await app.request("/compose/../../etc")).status).toBe(404);
    expect((await app.request("/compose/not-a-turn")).status).toBe(400);
  });
});

describe("compose without a ready AI route", () => {
  it("says so plainly and never calls the model", async () => {
    const repository = new BlackboardRepository((await KyselyPGlite.create()).dialect, { validate: viewValidator(catalog) });
    await repository.bootstrap();
    const internalFetch = vi.fn(async (_c: Context, path: string) => (path.startsWith("/api/bridge/ai/routes") ? json({ routes: [], defaultRoute: null }) : json([])));
    const service = new BlackboardService({ repository, catalog, hub: new BlackboardSubscriptionHub(), log: { warn: vi.fn() } });
    const app = createBlackboardRoutes({ service, gate: { isEnabled: async () => true }, getUserId: () => "user_a", internalFetch });
    const response = await app.request("/compose", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "show my apps" }) });
    expect(response.status).toBe(422);
    expect(((await response.json()) as { error: string }).error).toBe("No AI model is ready. Connect one in Settings → Agents & providers.");
    expect(internalFetch.mock.calls.some(([, path]) => path === "/api/bridge/ai")).toBe(false);
    await repository.destroy();
  });
});
