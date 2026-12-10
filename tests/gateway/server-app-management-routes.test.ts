import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createFeatureGate } from "../../packages/gateway/src/public-api/feature-gate.js";
import { registerAppManagementRoutes } from "../../packages/gateway/src/server/app-management-routes.js";
import { registerHomeUtilityRoutes } from "../../packages/gateway/src/server/home-utility-routes.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

async function createApp() {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-app-routes-"));
  homes.push(homePath);
  await mkdir(join(homePath, "apps"));
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  registerAppManagementRoutes(app, { homePath });
  return app;
}

describe("gateway app management route registration", () => {
  it.each([
    { studio: true, enabled: true, catalogStatus: 200 },
    { studio: false, enabled: false, catalogStatus: 503 },
  ])("aligns Store visibility and route admission with the owner snapshot (Studio=$studio)", async ({ studio, enabled, catalogStatus }) => {
    vi.stubEnv("MATRIX_USER_ID", "owner");
    vi.stubEnv("MATRIX_FLAGS", "");
    vi.stubEnv("PLATFORM_INTERNAL_URL", "");
    const homePath = await mkdtemp(join(tmpdir(), "matrix-store-owner-flags-"));
    homes.push(homePath);
    const readSnapshot = vi.fn(async () => Response.json({
      flags: { studio_v2: studio, studio_v2_store: true },
    }));
    const storeFeatureGate = createFeatureGate({
      env: {},
      platformInternalUrl: "http://platform.test",
      handle: "owner-computer",
      upgradeToken: "test-token",
      fetch: readSnapshot,
    });
    const app = new Hono();
    app.use("*", async (c, next) => {
      markAuthContextReady(c);
      setPlatformVerifiedPrincipal(c, "owner");
      await next();
    });
    const routes = registerHomeUtilityRoutes({ app, homePath, storeFeatureGate } as never);
    try {
      const flags = await app.request("/api/store/flags");
      expect(flags.status).toBe(200);
      expect(await flags.json()).toEqual({ enabled });
      expect((await app.request("/api/store/catalog")).status).toBe(catalogStatus);
      expect(readSnapshot).toHaveBeenCalledTimes(1);
    } finally {
      await routes.close();
    }
  });

  it("registers the app catalog and rejects an invalid icon slug", async () => {
    const app = await createApp();
    const catalog = await app.request("/api/apps");
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toEqual([]);
    const invalidIcon = await app.request("/api/apps/bad.slug/icon", { method: "POST" });
    expect(invalidIcon.status).toBe(400);
    expect(await invalidIcon.json()).toEqual({ error: "Invalid slug" });
  });

  it("snapshots the computer version at Store route registration", async () => {
    vi.stubEnv("MATRIX_USER_ID", "owner");
    vi.stubEnv("MATRIX_FLAGS", "all");
    vi.stubEnv("PLATFORM_INTERNAL_URL", "");
    const files = await mkdtemp(join(tmpdir(), "matrix-store-version-"));
    homes.push(files);
    const startup = join(files, "startup");
    const replacement = join(files, "replacement");
    await writeFile(startup, "2026.12.1");
    await writeFile(replacement, "2026.12.2");
    vi.stubEnv("MATRIX_BUNDLE_VERSION_FILE", startup);
    const app = await createApp();
    vi.stubEnv("MATRIX_BUNDLE_VERSION_FILE", replacement);

    for (let i = 0; i < 2; i += 1) {
      const response = await app.request("/api/store/installs/plan", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ listingId: "matrix:folio" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ computer: { version: "2026.12.1" } });
    }
  });

  it("limits DELETE request bodies before app deletion", async () => {
    const app = await createApp();
    const response = await app.request("/api/apps/absent", {
      method: "DELETE",
      headers: { "content-type": "text/plain", "content-length": "4097" },
      body: "x".repeat(4097),
    });
    expect(response.status).toBe(413);
  });

  it("rejects a non-string rename payload at the route boundary", async () => {
    const app = await createApp();
    const response = await app.request("/api/apps/notes/rename", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: 42 }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid request body" });
  });

  it("rejects a malformed rename body without surfacing a parser failure", async () => {
    const app = await createApp();
    const response = await app.request("/api/apps/notes/rename", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid JSON body" });
  });

  it("rejects an invalid slug on rename before touching the filesystem", async () => {
    const app = await createApp();
    const response = await app.request("/api/apps/bad.slug/rename", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Renamed" }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid slug" });
  });

  it("hands the Matrix Store's shutdown up to the gateway, whose close path calls it (ENG-764)", async () => {
    vi.stubEnv("MATRIX_USER_ID", "owner");
    vi.stubEnv("MATRIX_FLAGS", "all");
    vi.stubEnv("PLATFORM_INTERNAL_URL", "");
    const homePath = await mkdtemp(join(tmpdir(), "matrix-app-routes-"));
    homes.push(homePath);
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
    // The gateway registers these routes through registerHomeUtilityRoutes.
    const routes = registerHomeUtilityRoutes({ app, homePath, appRegistry: { register: async () => undefined } } as never);
    const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const catalog = await (await app.request("/api/store/catalog")).json() as { items: { id: string }[] };
    const plan = await (await post("/api/store/installs/plan", { listingId: catalog.items[0]!.id })).json() as { planId: string };
    await routes.close();
    // A closed Store accepts no new install.
    const refused = await post("/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "busy" });

    const server = await readFile("packages/gateway/src/server.ts", "utf8");
    expect(server).toContain("const homeUtilityRoutes = registerHomeUtilityRoutes({");
    expect(server).toContain("storeFeatureGate: publicApiGate");
    expect(server.slice(server.indexOf("async close("))).toContain("await homeUtilityRoutes.close()");
  });

  it("rejects a non-string icon style at the route boundary", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    const app = await createApp();
    const response = await app.request("/api/apps/notes/icon", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ style: { evil: true } }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid request body" });
  });
});
