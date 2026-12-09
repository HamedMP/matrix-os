import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { StoreHomeSchema, type StoreCatalogPage, type StoreListing } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";

function community(id: string, installCount: number, minMatrixVersion?: string): StoreListing {
  return {
    id, slug: id, kind: "app", name: id, tagline: "Get paid on time", description: "Chases unpaid invoices.",
    category: "money", icon: { type: "system", slug: "folio" }, creator: { kind: "person", name: "Sam" }, firstParty: false,
    version: "1.0.0", rating: { average: 4.5, count: 10 }, installCount,
    worksWith: [{ id: "stripe", name: "Stripe", optional: false, actions: ["list_invoices"] }], highlights: [],
    publishedAt: "2026-12-07T00:00:00.000Z", updatedAt: "2026-12-07T00:00:00.000Z",
    ...(minMatrixVersion ? { minMatrixVersion } : {}),
  };
}

/** The real gateway routes, catalog service and platform client; only the platform's catalog page is scripted. */
function build(items: StoreListing[], version: string) {
  const page: StoreCatalogPage = { items, nextCursor: null, asOf: "2026-12-08T00:00:00.000Z", stale: false };
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  registerStoreRoutes(app, {
    homePath: "/nonexistent", ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, computer: { name: "Maya's Matrix", version },
    gallery: { async list() { return []; }, async install() { throw new Error("not used"); } },
    platform: createStorePlatformClient({ url: "http://platform.test", fetchImpl: async () => Response.json(page) }),
  });
  return app;
}

// Codex r6 P1-6. Outcome: the Store never offers Get for an app this computer cannot run.
// Fault: browse and home listings carried no compatibility for the target computer, so the
// featured hero of an app that needs a newer Matrix showed Get and failed at install.
describe("gateway store catalog: compatibility with this computer (R-ER-4)", () => {
  const items = [community("needs-newer", 500, "2027.1.0"), community("runs-here", 100, "2026.11.0"), community("no-minimum", 50)];

  it("marks a featured and a browsed listing that needs a newer Matrix as incompatible", async () => {
    const app = build(items, "2026.12.1");
    const home = StoreHomeSchema.parse(await (await app.request("/api/store/catalog/home")).json());
    const blocked = { minVersion: "2027.1.0", currentVersion: "2026.12.1" };
    expect(home.featured).toMatchObject({ id: "needs-newer", incompatible: blocked });
    const top = home.sections.topApps.status === "ok" ? home.sections.topApps.items : [];
    expect(top.find(l => l.id === "needs-newer")?.incompatible).toEqual(blocked);
    expect(top.find(l => l.id === "runs-here")).not.toHaveProperty("incompatible");
    expect(top.find(l => l.id === "no-minimum")).not.toHaveProperty("incompatible");
    const list = await (await app.request("/api/store/catalog?kind=app")).json() as { items: { id: string; incompatible?: unknown }[] };
    expect(list.items.find(l => l.id === "needs-newer")?.incompatible).toEqual(blocked);
  });

  it("holds nothing back on a computer that is new enough", async () => {
    const home = StoreHomeSchema.parse(await (await build(items, "2027.2.0").request("/api/store/catalog/home")).json());
    expect(home.featured).toMatchObject({ id: "needs-newer" });
    expect(home.featured).not.toHaveProperty("incompatible");
  });
});
