import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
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
  registerAppManagementRoutes(app, { homePath });
  return app;
}

describe("gateway app management route registration", () => {
  it("registers the app catalog and rejects an invalid icon slug", async () => {
    const app = await createApp();
    const catalog = await app.request("/api/apps");
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toEqual([]);
    const invalidIcon = await app.request("/api/apps/bad.slug/icon", { method: "POST" });
    expect(invalidIcon.status).toBe(400);
    expect(await invalidIcon.json()).toEqual({ error: "Invalid slug" });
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
    routes.close();
    // A closed Store accepts no new install.
    const refused = await post("/api/store/installs", { type: "start", planId: plan.planId, planRevision: 1, skipped: [] });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "busy" });

    const server = await readFile("packages/gateway/src/server.ts", "utf8");
    expect(server).toContain("const homeUtilityRoutes = registerHomeUtilityRoutes({");
    expect(server.slice(server.indexOf("async close() {"))).toContain("homeUtilityRoutes.close();");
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
