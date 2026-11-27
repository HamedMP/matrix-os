import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import type { CollaborativeAppShare } from "@matrix-os/contracts";
import { createAppDb, type AppDb } from "../../packages/gateway/src/app-db.js";
import { invalidateAppIndexCache } from "../../packages/gateway/src/app-runtime/app-index.js";
import { AppCatalogStateRepository } from "../../packages/gateway/src/app-manager/catalog-state-repository.js";
import { registerAppManagerRoutes } from "../../packages/gateway/src/app-manager/routes.js";
import { createOwnerAppManager, resolveAppManagerOwnerId } from "../../packages/gateway/src/app-manager/wiring.js";
import { AppManagerService, type AppSharePort } from "../../packages/gateway/src/app-manager/service.js";
import { registerAppManagementRoutes } from "../../packages/gateway/src/server/app-management-routes.js";
import { JWT_CLAIMS_CONTEXT_KEY, markAuthContextReady } from "../../packages/gateway/src/request-principal.js";
import type { ServerMessage } from "../../packages/gateway/src/server/types.js";

const OWNER = "owner-1";

function share(state: CollaborativeAppShare["state"]): CollaborativeAppShare {
  return {
    scopeId: "0b8a8c58-7f0e-4c7e-9a3f-111111111111",
    organizationId: "org_team",
    owner: { actorId: OWNER, displayName: "Owner" },
    build: { catalogId: "0b8a8c58-7f0e-4c7e-9a3f-222222222222", buildId: "a".repeat(64) },
    readinessId: "0b8a8c58-7f0e-4c7e-9a3f-333333333333",
    state,
    shareRevision: "3",
    bindingRevision: "5",
    dataRevision: "1",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  } as CollaborativeAppShare;
}

describe("Settings > Apps gateway routes", () => {
  let homePath: string;
  let db: AppDb;
  let kysely: Kysely<any>;
  let repository: AppCatalogStateRepository;
  let shares: AppSharePort | undefined;
  let collaborationConfigured: boolean;
  let messages: ServerMessage[];
  let forgotten: string[];
  let app: Hono;

  async function writeApp(relativePath: string, manifest: Record<string, unknown>) {
    const dir = join(homePath, "apps", relativePath);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "index.html"), "<html></html>");
    await writeFile(join(dir, "matrix.json"), JSON.stringify({
      version: "1.0.0", runtimeVersion: "^24.0.0", runtime: "static", ...manifest,
    }));
  }

  function request(path: string, init: RequestInit & { user?: string | null } = {}) {
    const { user = OWNER, ...rest } = init;
    return app.request(path, { ...rest, headers: { ...(user ? { "x-test-user": user } : {}), ...rest.headers } });
  }
  const act = (slug: string, body: unknown, user?: string | null) => request(`/api/apps/manage/${slug}/actions`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), user,
  });
  const catalogSlugs = async (query = "") => ((await (await request(`/api/apps${query}`)).json()) as Array<{ slug?: string }>)
    .map((entry) => entry.slug);

  beforeEach(async () => {
    homePath = await mkdtemp(join(tmpdir(), "app-manager-routes-"));
    await mkdir(join(homePath, "apps"), { recursive: true });
    await writeApp("notes", { name: "Notes", slug: "notes" });
    await writeApp("todo", { name: "Todo", slug: "todo" });
    await writeApp("parked", { name: "Parked", slug: "parked", hidden: true });
    await writeApp("games/snake", { name: "Snake", slug: "snake" });
    invalidateAppIndexCache();
    const instance = await KyselyPGlite.create();
    const created = createAppDb({ dialect: instance.dialect });
    db = created.db;
    kysely = created.kysely;
    await db.bootstrap();
    repository = new AppCatalogStateRepository(kysely);
    await repository.bootstrap();
    shares = undefined;
    collaborationConfigured = false;
    messages = [];
    forgotten = [];
    const service = new AppManagerService({
      homePath, repository,
      shares: () => {
        if (shares) return { kind: "ready", service: shares };
        return collaborationConfigured ? { kind: "unavailable" } : { kind: "none" };
      },
      onCatalogChanged: ({ slug, change }) => messages.push({ type: "apps:catalog-changed", slug, change }),
      onDeleted: (slug) => forgotten.push(slug),
    });
    app = new Hono();
    app.use("*", async (c, next) => {
      markAuthContextReady(c);
      const user = c.req.header("x-test-user");
      if (user) c.set(JWT_CLAIMS_CONTEXT_KEY as never, { sub: user } as never);
      await next();
    });
    registerAppManagerRoutes(app, { service, ownerId: OWNER });
    registerAppManagementRoutes(app, { homePath, catalogFilter: service });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.destroy();
    await rm(homePath, { recursive: true, force: true });
    invalidateAppIndexCache();
  });

  it("hides hidden and archived apps from the catalog and launcher bootstrap unless included", async () => {
    expect(await catalogSlugs()).toEqual(["notes", "snake", "todo"]);
    expect((await act("notes", { type: "hide" })).status).toBe(200);
    expect((await act("todo", { type: "archive" })).status).toBe(200);
    expect(await catalogSlugs()).toEqual(["snake"]);
    expect(await catalogSlugs("?include=hidden")).toEqual(["notes", "snake"]);
    expect(await catalogSlugs("?include=hidden,archived")).toEqual(["notes", "snake", "todo"]);
    const bootstrap = await (await request("/api/shell/bootstrap")).json() as { apps: Array<{ slug?: string }> };
    expect(bootstrap.apps.map((entry) => entry.slug)).toEqual(["snake"]);
    expect((await request("/api/apps?include=deleted")).status).toBe(400);
    expect((await request("/api/apps?include=hidden,hidden,archived")).status).toBe(400);
    expect(messages).toEqual([
      { type: "apps:catalog-changed", slug: "notes", change: "hidden" },
      { type: "apps:catalog-changed", slug: "todo", change: "archived" },
    ]);
  });

  it("keeps the manifest hidden flag authoritative and does not manage parked apps", async () => {
    expect(await catalogSlugs("?include=hidden,archived")).not.toContain("parked");
    expect((await act("parked", { type: "show" })).status).toBe(404);
  });

  it("lists every app with Added date, state, and the owner's opens for the range", async () => {
    await repository.recordOpen("notes");
    await repository.recordOpen("notes");
    await act("todo", { type: "hide" });
    const response = await request("/api/apps/manage?range=7");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json() as { range: { days: number }; apps: Array<Record<string, any>> };
    expect(body.range.days).toBe(7);
    const notes = body.apps.find((entry) => entry.slug === "notes")!;
    const birth = (await stat(join(homePath, "apps", "notes", "matrix.json"))).birthtime;
    expect(new Date(notes.createdAt).getTime()).toBeLessThanOrEqual(Date.now());
    if (birth.getTime() > 0) expect(notes.createdAt).toBe(birth.toISOString());
    expect(notes).toMatchObject({ name: "Notes", hidden: false, archivedAt: null });
    expect(notes.activity.owner.opens).toBe(2);
    expect(body.apps.find((entry) => entry.slug === "todo")).toMatchObject({ hidden: true });
    expect(body.apps.map((entry) => entry.slug).sort()).toEqual(["notes", "snake", "todo"]);
    expect((await request("/api/apps/manage?range=14")).status).toBe(400);
  });

  it("validates the action union, slug, and app existence at the boundary", async () => {
    expect((await act("notes", { type: "delete" })).status).toBe(400);
    expect((await act("notes", { type: "hide", extra: true })).status).toBe(400);
    expect((await act("notes", [])).status).toBe(400);
    expect((await request("/api/apps/manage/notes/actions", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{",
    })).status).toBe(400);
    expect((await act("Bad.Slug", { type: "hide" })).status).toBe(400);
    expect((await act("ghost", { type: "hide" })).status).toBe(404);
    expect((await request("/api/apps/manage/notes/actions", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "x".repeat(2048) }),
    })).status).toBe(413);
  });

  it("serves only the owner: other principals are forbidden and a missing principal is unauthorized", async () => {
    expect((await request("/api/apps/manage", { user: "member-2" })).status).toBe(403);
    expect((await act("notes", { type: "hide" }, "member-2")).status).toBe(403);
    expect((await request("/api/apps/manage/notes", { method: "DELETE", user: "member-2" })).status).toBe(403);
    vi.stubEnv("MATRIX_AUTH_TOKEN", "configured");
    expect((await request("/api/apps/manage", { user: null })).status).toBe(401);
    expect((await repository.listStates()).get("notes")?.hidden ?? false).toBe(false);
  });

  it("answers 503 when owner Postgres is unavailable", async () => {
    const bare = new Hono();
    bare.use("*", async (c, next) => { markAuthContextReady(c); c.set(JWT_CLAIMS_CONTEXT_KEY as never, { sub: OWNER } as never); await next(); });
    registerAppManagerRoutes(bare, { service: null, ownerId: OWNER });
    const response = await bare.request("/api/apps/manage");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "App management is unavailable", code: "unavailable" });
  });

  it("archive stops the active share; a failed stop keeps the app archived and reports it for Retry", async () => {
    const stop = vi.fn<AppSharePort["stop"]>().mockRejectedValueOnce(new Error("platform down"))
      .mockResolvedValueOnce(share("stopped"));
    shares = { get: vi.fn(async () => share("active")), stop };
    const failed = await act("notes", { type: "archive" });
    expect(failed.status).toBe(200);
    const failedBody = await failed.json() as { app: { archivedAt: string | null }; stillShared: unknown[] };
    expect(failedBody.app.archivedAt).not.toBeNull();
    expect(failedBody.stillShared).toEqual([{ kind: "organization", organizationId: "org_team", reason: "stop_failed" }]);
    expect(await catalogSlugs()).not.toContain("notes");

    const retried = await act("notes", { type: "archive" });
    expect(await retried.json()).toMatchObject({ app: { archivedAt: failedBody.app.archivedAt }, stillShared: [] });
    expect(stop).toHaveBeenLastCalledWith(OWNER, "notes", expect.objectContaining({
      expectedShareRevision: "3", expectedBindingRevision: "5",
    }));

    const restored = await act("notes", { type: "restore" });
    expect(await restored.json()).toMatchObject({ app: { archivedAt: null }, stillShared: [] });
    expect(stop).toHaveBeenCalledTimes(2);
    expect(await catalogSlugs()).toContain("notes");
  });

  it("archive reports shares it cannot verify when sharing is configured but unreachable", async () => {
    collaborationConfigured = true;
    const response = await act("notes", { type: "archive" });
    expect(await response.json()).toMatchObject({
      app: { slug: "notes" }, stillShared: [{ kind: "organization", organizationId: null, reason: "unavailable" }],
    });
  });

  it("refuses to delete an app that is not archived", async () => {
    const response = await request("/api/apps/manage/notes", { method: "DELETE" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Archive the app before deleting it", code: "not_archived" });
    await expect(stat(join(homePath, "apps", "notes", "matrix.json"))).resolves.toBeDefined();
    expect((await request("/api/apps/manage/ghost", { method: "DELETE" })).status).toBe(404);
  });

  it("refuses to delete while a share is still active, keeping files and data", async () => {
    shares = { get: vi.fn(async () => share("active")), stop: vi.fn(async () => { throw new Error("down"); }) };
    await act("notes", { type: "archive" });
    const response = await request("/api/apps/manage/notes", { method: "DELETE" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "still_shared", stillShared: [{ organizationId: "org_team" }] });
    await expect(stat(join(homePath, "apps", "notes", "matrix.json"))).resolves.toBeDefined();
  });

  it("deletes an archived app's files, schema, registry row, KV rows and stats", async () => {
    await db.createAppSchema("gamessnake");
    await db.createTable("gamessnake", "scores", { points: "integer" });
    await sql`INSERT INTO public._apps (slug, name) VALUES ('gamessnake', 'Snake')`.execute(kysely);
    await sql`INSERT INTO public._kv (app, key, value) VALUES ('snake', 'best', '9')`.execute(kysely);
    await mkdir(join(homePath, "data", "snake"), { recursive: true });
    await mkdir(join(homePath, "system", "icons"), { recursive: true });
    await writeFile(join(homePath, "system", "icons", "snake.png"), "png");
    await repository.recordOpen("snake");
    await act("snake", { type: "archive" });

    const response = await request("/api/apps/manage/snake", { method: "DELETE" });
    expect(response.status).toBe(200);
    for (const path of ["apps/games/snake", "data/snake", "system/icons/snake.png"]) {
      await expect(stat(join(homePath, path))).rejects.toMatchObject({ code: "ENOENT" });
    }
    await expect(stat(join(homePath, "apps", "notes"))).resolves.toBeDefined();
    const leftovers = await sql<{ count: number }>`SELECT
      (SELECT count(*) FROM information_schema.schemata WHERE schema_name = 'gamessnake')
      + (SELECT count(*) FROM public._apps WHERE slug = 'gamessnake')
      + (SELECT count(*) FROM public._kv WHERE app = 'snake')
      + (SELECT count(*) FROM public.app_activity_daily WHERE app_slug = 'snake')
      + (SELECT count(*) FROM public.app_catalog_state WHERE app_slug = 'snake') AS count`.execute(kysely);
    expect(Number(leftovers.rows[0]?.count)).toBe(0);
    expect(forgotten).toEqual(["gamessnake"]);
    expect(messages.at(-1)).toEqual({ type: "apps:catalog-changed", slug: "snake", change: "deleted" });
    expect(await catalogSlugs("?include=hidden,archived")).toEqual(["notes", "todo"]);
  });

  it("limits DELETE bodies, including requests without a content length", async () => {
    await act("notes", { type: "archive" });
    const declared = await request("/api/apps/manage/notes", {
      method: "DELETE", headers: { "content-type": "text/plain", "content-length": "2048" }, body: "x".repeat(2048),
    });
    expect(declared.status).toBe(413);
    const stream = new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode("x".repeat(2048)));
      controller.close();
    } });
    const chunked = await request("/api/apps/manage/notes", {
      method: "DELETE", body: stream, duplex: "half",
    } as RequestInit & { duplex: "half" });
    expect(chunked.status).toBe(413);
    await expect(stat(join(homePath, "apps", "notes", "matrix.json"))).resolves.toBeDefined();
  });
});

describe("Settings > Apps gateway composition", () => {
  it("accepts the configured owner, and the dev default only without auth outside production", () => {
    expect(resolveAppManagerOwnerId({ MATRIX_USER_ID: "u1", MATRIX_CLERK_USER_ID: "c1" })).toBe("u1");
    expect(resolveAppManagerOwnerId({ MATRIX_CLERK_USER_ID: "c1" })).toBe("c1");
    expect(resolveAppManagerOwnerId({ NODE_ENV: "test" })).toBe("default");
    expect(resolveAppManagerOwnerId({ NODE_ENV: "production" })).toBeNull();
    expect(resolveAppManagerOwnerId({ MATRIX_AUTH_TOKEN: "t" })).toBeNull();
  });

  it("is absent without owner Postgres and maps unconfigured sharing to no shares", async () => {
    const input = { homePath: "/nonexistent", shares: () => undefined, broadcast: () => {}, forgetProvisionedAppSlug: () => {} };
    expect(createOwnerAppManager({ ...input, repository: null, collaborationConfigured: false })).toBeNull();
    const fakeRepository = {} as AppCatalogStateRepository;
    const none = createOwnerAppManager({ ...input, repository: fakeRepository, collaborationConfigured: false }) as any;
    const unavailable = createOwnerAppManager({ ...input, repository: fakeRepository, collaborationConfigured: true }) as any;
    expect(none.options.shares()).toEqual({ kind: "none" });
    expect(unavailable.options.shares()).toEqual({ kind: "unavailable" });
  });
});
