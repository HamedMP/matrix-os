import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import catalogJson from "../../../home/system/app-gallery.json" with { type: "json" };
import { AppGalleryCatalogSchema, type GalleryAppListing } from "../../../packages/contracts/src/app-gallery.js";
import { firstPartyListingFromGalleryApp, StoreHomeSchema, type StoreCatalogPage, type StoreListing } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";
import { StoreCatalogCache } from "../../../packages/gateway/src/store/catalog-cache.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import type { AppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";

const ENV = { MATRIX_FLAGS: "studio_v2,studio_v2_store" } as NodeJS.ProcessEnv;
const gallery = AppGalleryCatalogSchema.parse(catalogJson);
const fakeGallery = (installed: string[] = []): AppGalleryService => ({
  async list(): Promise<GalleryAppListing[]> {
    return gallery.apps.map(app => ({ ...app, installed: installed.includes(app.id), ...(installed.includes(app.id) ? { launchPath: `apps/${app.id}`, installedName: app.name } : {}) }));
  },
  async install() { throw new Error("not used"); },
});

function community(id: string, overrides: Partial<StoreListing> = {}): StoreListing {
  return {
    id, slug: id, kind: "app", name: "Invoice Chaser", tagline: "Get paid on time", description: "Chases unpaid invoices.",
    category: "money", icon: { type: "system", slug: "folio" }, creator: { kind: "person", name: "Sam" }, firstParty: false,
    version: "1.0.0", rating: { average: 4.5, count: 10 }, installCount: 120,
    worksWith: [{ id: "stripe", name: "Stripe", optional: false, actions: ["list_invoices"] }], highlights: [],
    publishedAt: "2026-12-07T00:00:00.000Z", updatedAt: "2026-12-07T00:00:00.000Z", ...overrides,
  };
}
const page = (items: StoreListing[]): StoreCatalogPage => ({ items, nextCursor: null, asOf: "2026-12-08T00:00:00.000Z", stale: false });

function build(options: { userId?: string | null; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; platform?: null; homePath?: string } = {}) {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); if (options.userId !== null) setPlatformVerifiedPrincipal(c, options.userId ?? "owner"); await next(); });
  const platform = options.platform === null ? null : createStorePlatformClient({ url: "http://platform.test", fetchImpl: options.fetchImpl ?? (async () => Response.json(page([]))) });
  registerStoreRoutes(app, { homePath: options.homePath ?? "/nonexistent", ownerIds: ["owner"], env: options.env ?? ENV, gallery: fakeGallery(["folio"]), platform });
  return app;
}

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(s => new Promise(r => s.close(r)))); });

describe("gateway store catalog: auth and flags", () => {
  it("a non-owner principal is refused and never sees the catalog", async () => {
    const res = await build({ userId: "intruder" }).request("/api/store/catalog/home");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("with the flag off the Store answers 503 unavailable, never 404", async () => {
    const app = build({ env: { MATRIX_FLAGS: "studio_v2" } as NodeJS.ProcessEnv });
    const res = await app.request("/api/store/catalog/home");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
    expect(await (await app.request("/api/store/flags")).json()).toEqual({ enabled: false });
  });

  it("MATRIX_FLAGS follows the WS-2 contract: all, -name, and parents gate children", async () => {
    const status = async (flags: string) => (await build({ env: { MATRIX_FLAGS: flags } as NodeJS.ProcessEnv }).request("/api/store/catalog/home")).status;
    expect(await status("all")).toBe(200);
    expect(await status("all,-studio_v2_store")).toBe(503);
    expect(await status("all,-studio_v2")).toBe(503);
    expect(await status("studio_v2_store")).toBe(503);
  });

  it("rejects a malformed listing id at the boundary", async () => {
    const res = await build().request("/api/store/listings/..%2Fetc");
    expect(res.status).toBe(400);
  });
});

describe("gateway store catalog: home", () => {
  it("shows the 31 bundled starters as Made by Matrix with local install state, even without a platform", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-store-catalog-"));
    await mkdir(join(homePath, "apps/folio"), { recursive: true });
    await writeFile(join(homePath, "apps/folio/matrix.json"), JSON.stringify({ icon: "gallery-folio", listingTrust: "first_party" }));
    const res = await build({ platform: null, homePath }).request("/api/store/catalog/home")
      .finally(() => rm(homePath, { recursive: true, force: true }));
    expect(res.status).toBe(200);
    const home = StoreHomeSchema.parse(await res.json());
    expect(home.sections.madeByMatrix.status).toBe("ok");
    if (home.sections.madeByMatrix.status !== "ok") throw new Error("unreachable");
    expect(home.sections.madeByMatrix.items).toHaveLength(12);
    const folio = home.forYouCandidates.find(l => l.slug === "folio");
    expect(folio).toMatchObject({ installed: true, launchPath: "apps/folio", firstParty: true });
    expect(home.sections.newThisWeek.status).toBe("hidden");
    expect(home.stale).toBe(false);
  });

  it("merges community listings from the platform into Top apps", async () => {
    const res = await build({ fetchImpl: async () => Response.json(page([community("c1")])) }).request("/api/store/catalog/home");
    const home = StoreHomeSchema.parse(await res.json());
    expect(home.sections.topApps).toMatchObject({ status: "ok", items: [{ id: "c1", installed: false }] });
  });

  it("carries the Store's own link for a listing through browse and detail, for community and Made by Matrix apps (Codex P1-14)", async () => {
    const link = (id: string) => `https://app.matrix-os.com/store/listing/${id}`;
    const folio = { ...firstPartyListingFromGalleryApp(gallery.apps.find(app => app.id === "folio")!, "2026-12-01T00:00:00.000Z"), installCount: 7, permalink: link("matrix:folio") };
    const c1 = community("c1", { permalink: link("c1") });
    let platformUp = true;
    const app = build({ fetchImpl: async url => {
      if (!platformUp) return new Response("down", { status: 503 });
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/listings/c1")) return Response.json(c1);
      if (path.endsWith("/listings/matrix%3Afolio") || path.endsWith("/listings/matrix:folio")) return Response.json(folio);
      return Response.json(page([c1, folio]));
    } });
    const home = StoreHomeSchema.parse(await (await app.request("/api/store/catalog/home")).json());
    if (home.sections.topApps.status !== "ok") throw new Error("unreachable");
    expect(home.sections.topApps.items.map(item => [item.id, item.permalink])).toEqual([["c1", link("c1")], ["matrix:folio", link("matrix:folio")]]);
    expect(await (await app.request("/api/store/listings/c1")).json()).toMatchObject({ id: "c1", permalink: link("c1") });
    expect(await (await app.request("/api/store/listings/matrix:folio")).json()).toMatchObject({ id: "matrix:folio", firstParty: true, installCount: 7, permalink: link("matrix:folio") });
    // Without the platform a bundled app still opens; it has no link to share, and none is invented.
    platformUp = false;
    const offline = await (await app.request("/api/store/listings/matrix:folio")).json() as Record<string, unknown>;
    expect(offline).toMatchObject({ id: "matrix:folio", firstParty: true, installCount: 0 });
    expect(offline).not.toHaveProperty("permalink");
  });

  // Codex r9 P3-1. Outcome: a Made by Matrix app's version history shows when its release came out.
  // Fault: the merge of the platform's copy into the bundled listing kept counts and the link and
  // dropped `releasedAt`, so the date was missing even though the platform had sent it.
  it("shows the platform's release date for a bundled app when it is about the bundled release, and none when it is about another", async () => {
    const bundled = firstPartyListingFromGalleryApp(gallery.apps.find(app => app.id === "folio")!, "2026-12-01T00:00:00.000Z");
    let platformCopy: StoreListing = { ...bundled, releasedAt: "2026-12-03T10:00:00.000Z" };
    const app = build({ fetchImpl: async url => new URL(String(url)).pathname.includes("/listings/") ? Response.json(platformCopy) : Response.json(page([platformCopy])) });
    // Asked as a client that reads release dates (shape 2); the first shape has none.
    const headers = { "x-matrix-store-client-shape": "2" };
    expect(await (await app.request("/api/store/listings/matrix:folio", { headers })).json()).toMatchObject({ id: "matrix:folio", version: bundled.version, releasedAt: "2026-12-03T10:00:00.000Z" });
    const home = StoreHomeSchema.parse(await (await app.request("/api/store/catalog/home", { headers })).json());
    if (home.sections.madeByMatrix.status !== "ok" || home.sections.topApps.status !== "ok") throw new Error("unreachable");
    expect(home.sections.topApps.items.find(item => item.id === "matrix:folio")).toMatchObject({ releasedAt: "2026-12-03T10:00:00.000Z" });

    // The platform's live release is not the one this computer bundles: its date says nothing about ours.
    platformCopy = { ...bundled, version: "9.9.9", releasedAt: "2027-01-01T00:00:00.000Z" };
    const other = await (await app.request("/api/store/listings/matrix:folio", { headers })).json() as Record<string, unknown>;
    expect(other).toMatchObject({ id: "matrix:folio", version: bundled.version });
    expect(other).not.toHaveProperty("releasedAt");
  });

  it("a platform outage with nothing cached fails only the community sections; Made by Matrix still renders", async () => {
    const res = await build({ fetchImpl: async () => new Response("db down: postgres://secret", { status: 503 }) }).request("/api/store/catalog/home");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("postgres");
    const home = StoreHomeSchema.parse(JSON.parse(text));
    expect(home.sections.topApps.status).toBe("error");
    expect(home.sections.madeByMatrix.status).toBe("ok");
    expect(home.stale).toBe(true);
  });

  it("a platform outage after a successful read serves the cached catalog marked stale with its asOf", async () => {
    let up = true;
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
    let clock = 1_000_000;
    const { createStoreCatalogService } = await import("../../../packages/gateway/src/store/catalog-service.js");
    const platform = createStorePlatformClient({ url: "http://platform.test", fetchImpl: async () => up ? Response.json(page([community("c1")])) : new Response("", { status: 503 }) });
    const catalog = createStoreCatalogService({ gallery: fakeGallery(), platform, cache: new StoreCatalogCache(200, 60_000, () => clock), now: () => clock });
    registerStoreRoutes(app, { homePath: "/x", ownerIds: ["owner"], env: ENV, gallery: fakeGallery(), platform, catalog });
    expect((await app.request("/api/store/catalog/home")).status).toBe(200);
    up = false; clock += 120_000;
    const home = StoreHomeSchema.parse(await (await app.request("/api/store/catalog/home")).json());
    expect(home.stale).toBe(true);
    expect(home.asOf).toBe(new Date(1_000_000).toISOString());
    expect(home.sections.topApps).toMatchObject({ status: "ok", items: [{ id: "c1" }] });
  });
});

describe("gateway store catalog: platform fetch and cache bounds", () => {
  it("every platform fetch carries a timeout signal and refuses redirects", async () => {
    const inits: RequestInit[] = [];
    await build({ fetchImpl: async (_url, init) => { inits.push(init!); return Response.json(page([])); } }).request("/api/store/catalog/home");
    expect(inits.length).toBeGreaterThan(0);
    for (const init of inits) { expect(init.redirect).toBe("error"); expect(init.signal).toBeInstanceOf(AbortSignal); }
  });

  it("a hanging platform is aborted by the timeout and answers unavailable", async () => {
    const server = createServer(() => { /* never responds */ });
    servers.push(server);
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const client = createStorePlatformClient({ url: `http://127.0.0.1:${port}`, timeoutMs: 50 });
    const started = Date.now();
    await expect(client.catalog({})).rejects.toMatchObject({ code: "unavailable" });
    expect(Date.now() - started).toBeLessThan(2_000);
    server.closeAllConnections();
  });

  it("the catalog cache holds at most its cap and evicts least recently used", () => {
    const cache = new StoreCatalogCache<number>(200, 60_000);
    for (let i = 0; i < 250; i += 1) { cache.set(`k${i}`, i); if (i === 199) cache.get("k0"); }
    expect(cache.size).toBe(200);
    expect(cache.get("k0")?.value).toBe(0);
    expect(cache.get("k1")).toBeUndefined();
    expect(cache.get("k249")?.value).toBe(249);
  });
});
