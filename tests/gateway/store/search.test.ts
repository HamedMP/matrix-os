import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import catalogJson from "../../../home/system/app-gallery.json" with { type: "json" };
import { AppGalleryCatalogSchema, type GalleryAppListing } from "../../../packages/contracts/src/app-gallery.js";
import { StoreSearchPageSchema, matchStoreListing, storeSearchTerms, firstPartyListingFromGalleryApp } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import type { StoreListing, StoreSearchPage } from "../../../packages/contracts/src/store/index.js";

const gallery = AppGalleryCatalogSchema.parse(catalogJson);
function build() {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  registerStoreRoutes(app, {
    homePath: "/x", ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform: null,
    gallery: { async list(): Promise<GalleryAppListing[]> { return gallery.apps.map(a => ({ ...a, installed: false })); }, async install() { throw new Error("unused"); } },
  });
  return app;
}
const search = async (qs: string) => { const res = await build().request(`/api/store/search?${qs}`); return { status: res.status, body: res.ok ? StoreSearchPageSchema.parse(await res.json()) : await res.json() }; };

describe("gateway store search (R-BR-6..9)", () => {
  it("finds apps by integration name and reports which fields matched", async () => {
    const { body } = await search("q=stripe");
    const ids = (body as { items: { listing: { slug: string }; matched: string[] }[] }).items.map(i => i.listing.slug);
    expect(ids).toEqual(expect.arrayContaining(["revenue", "cashflow"]));
    expect((body as { items: { matched: string[] }[] }).items.every(i => i.matched.includes("integrations"))).toBe(true);
  });

  it("all-terms search can be empty where an any-term prefix search (Close matches) is not", async () => {
    const strict = await search("q=stripe%20chess");
    expect((strict.body as { items: unknown[] }).items).toEqual([]);
    const close = await search("q=stripe%20chess&match=any");
    expect((close.body as { items: unknown[]; match: string }).items.length).toBeGreaterThan(1);
  });

  it("filters by category and works-with", async () => {
    const { body } = await search("q=a&match=any&category=money&worksWith=gmail");
    for (const item of (body as { items: { listing: { category: string; worksWith: { id: string }[] } }[] }).items) {
      expect(item.listing.category).toBe("money");
      expect(item.listing.worksWith.map(s => s.id)).toContain("gmail");
    }
  });

  it("rejects a query over 100 characters and more than 8 works-with ids at the route", async () => {
    expect((await search(`q=${"a".repeat(101)}`)).status).toBe(400);
    expect((await search(`q=x&worksWith=${Array.from({ length: 9 }, (_, i) => `s${i}`).join(",")}`)).status).toBe(400);
    expect((await search("q=%20%20")).status).toBe(400);
  });

  /**
   * Outcome: Discover's "Works with Google Drive" lists every app that works with Google Drive,
   * across pages. Fault (Codex r6 P1-3, round 7): the search needed text, the chip sent the
   * service's label, and an app that names the integration "Drive" failed the text condition.
   */
  it("a works-with or category filter with no text matches everything inside the filter, across pages", async () => {
    const drive = Array.from({ length: 30 }, (_, i): StoreListing => ({
      id: `pub${i}:drive-${i}`, slug: `drive-${i}`, kind: "app", name: `Backup ${i}`, tagline: "Keeps copies", description: "Copies files", category: "work",
      icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "x" }, firstParty: false, version: "1.0.0", rating: { average: 0, count: 0 }, installCount: 30 - i,
      // The publisher calls the integration "Drive": the label "Google Drive" is not in any field.
      worksWith: [{ id: "google_drive", name: "Drive", optional: false, actions: [] }], highlights: [], publishedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z",
    }));
    const forwarded: Record<string, string>[] = [];
    const platform = createStorePlatformClient({ url: "http://platform.test", fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname !== "/api/store/v2/search") return Response.json({ items: [], nextCursor: null, asOf: new Date().toISOString(), stale: false });
      forwarded.push(Object.fromEntries(u.searchParams));
      // Like the platform: text narrows the result, and no listing here contains "google".
      const hits = u.searchParams.get("q") || u.searchParams.get("worksWith") !== "google_drive" ? [] : drive;
      const pageNo = Number(u.searchParams.get("cursor") ?? "0");
      const page: StoreSearchPage = { items: hits.slice(pageNo * 24, pageNo * 24 + 24).map(listing => ({ listing: { ...listing, installed: false }, matched: ["integrations"] })), nextCursor: pageNo * 24 + 24 < hits.length ? String(pageNo + 1) : null, asOf: new Date().toISOString(), stale: false, match: "all" };
      return Response.json(page);
    } });
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
    registerStoreRoutes(app, { homePath: "/x", ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform,
      gallery: { async list(): Promise<GalleryAppListing[]> { return gallery.apps.map(a => ({ ...a, installed: false })); }, async install() { throw new Error("unused"); } } });
    const bundled = gallery.apps.filter(a => a.services.some(s => s.id === "google_drive")).map(a => `matrix:${a.id}`);
    expect(bundled.length).toBeGreaterThan(0);

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 6; i += 1) {
      const res = await app.request(`/api/store/search?worksWith=google_drive${cursor ? `&cursor=${cursor}` : ""}`);
      expect(res.status).toBe(200);
      const page = StoreSearchPageSchema.parse(await res.json());
      expect(page.match).toBe("all");
      expect(page.items.length).toBeLessThanOrEqual(24);
      for (const item of page.items) {
        expect(item.listing.worksWith.map(s => s.id)).toContain("google_drive");
        expect(item.matched).toEqual(["integrations"]);
      }
      seen.push(...page.items.map(item => item.listing.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(cursor).toBeNull();
    expect([...seen].sort()).toEqual([...bundled, ...drive.map(l => l.id)].sort());
    // The platform was asked for the filter alone: no text, all-terms mode.
    expect(forwarded.length).toBeGreaterThan(0);
    for (const sent of forwarded) expect(sent).toMatchObject({ worksWith: "google_drive", match: "all" });
    expect(forwarded.every(sent => !("q" in sent))).toBe(true);

    // Empty or punctuation-only text beside a filter is the same filter-only search, in any mode.
    for (const qs of ["q=&worksWith=google_drive", "q=%21%21&worksWith=google_drive", "worksWith=google_drive&match=any"]) {
      const page = StoreSearchPageSchema.parse(await (await app.request(`/api/store/search?${qs}`)).json());
      expect(page.items.length, qs).toBe(24);
      expect(page.match, qs).toBe("all");
    }
    // A category alone works the same way, on the bundled starters too.
    const money = StoreSearchPageSchema.parse(await (await app.request("/api/store/search?category=money")).json());
    expect(money.items.map(i => i.listing.id).sort()).toEqual(gallery.apps.map(a => firstPartyListingFromGalleryApp(a, "2026-12-01T00:00:00.000Z")).filter(l => l.category === "money").map(l => l.id).sort());
    expect(money.items.every(i => i.matched.join() === "category")).toBe(true);
    // Nothing to search for is still a bad request.
    for (const qs of ["", "q=", "q=%21%21", "worksWith="]) expect((await app.request(`/api/store/search?${qs}`)).status, qs).toBe(400);
  });

  it("property: every all-terms hit also matches as any-term, and matched fields are never empty", () => {
    const listings = gallery.apps.map(a => firstPartyListingFromGalleryApp(a, "2026-12-01T00:00:00.000Z"));
    const vocabulary = ["gm", "stri", "plan", "track", "note", "zzz", "money", "calendar", "chess", "work"];
    let seed = 7;
    const next = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
    for (let run = 0; run < 400; run += 1) {
      const q = vocabulary.filter(() => next() < 0.3).join(" ") || "note";
      const terms = storeSearchTerms(q);
      for (const listing of listings) {
        const all = matchStoreListing(listing, terms, "all");
        if (all) {
          expect(all.matched.length).toBeGreaterThan(0);
          expect(matchStoreListing(listing, terms, "any")).not.toBeNull();
        }
      }
    }
  });

  it("pages through local and platform hits without dropping any (Greptile #4109)", async () => {
    const remoteItems = Array.from({ length: 40 }, (_, i): StoreListing => ({
      id: `pub${i}:note-${i}`, slug: `note-${i}`, kind: "app", name: `Note ${i}`, tagline: "Notes", description: "Notes app", category: "work",
      icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "x" }, firstParty: false, version: "1.0.0", rating: { average: 0, count: 0 }, installCount: 0,
      worksWith: [], highlights: [], publishedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z",
    }));
    const platform = createStorePlatformClient({ url: "http://platform.test", fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname !== "/api/store/v2/search") return Response.json({ items: [], nextCursor: null, asOf: new Date().toISOString(), stale: false });
      // The platform binds its own cursor to the raw query string.
      if (u.searchParams.has("cursor") && u.searchParams.get("q") !== "note") {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      const pageNo = Number(u.searchParams.get("cursor") ?? "0");
      const page: StoreSearchPage = { items: remoteItems.slice(pageNo * 24, pageNo * 24 + 24).map(listing => ({ listing: { ...listing, installed: false }, matched: ["name"] })), nextCursor: pageNo * 24 + 24 < remoteItems.length ? String(pageNo + 1) : null, asOf: new Date().toISOString(), stale: false, match: "all" };
      return Response.json(page);
    } });
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
    registerStoreRoutes(app, { homePath: "/x", ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform,
      gallery: { async list(): Promise<GalleryAppListing[]> { return gallery.apps.map(a => ({ ...a, installed: false })); }, async install() { throw new Error("unused"); } } });
    const first = StoreSearchPageSchema.parse(await (await app.request("/api/store/search?q=note")).json());
    expect(first.nextCursor).toBeTruthy();
    const forged = Buffer.from(JSON.stringify({ o: 1, r: null, s: 0, d: false })).toString("base64url");
    for (const [q, cursor] of [
      ["q=note", forged],
      ["q=notes", first.nextCursor],
      ["q=note&match=any", first.nextCursor],
      ["q=note&category=money", first.nextCursor],
    ]) {
      const rejected = await app.request(`/api/store/search?${q}&cursor=${cursor}`);
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toEqual({ error: "invalid_request" });
    }
    const normalized = await app.request(`/api/store/search?q=NOTE&match=all&cursor=${first.nextCursor}`);
    expect(normalized.status).toBe(200);
    expect(StoreSearchPageSchema.parse(await normalized.json()).stale).toBe(false);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i += 1) {
      const page = StoreSearchPageSchema.parse(await (await app.request(`/api/store/search?q=note${cursor ? `&cursor=${cursor}` : ""}`)).json());
      seen.push(...page.items.map(item => item.listing.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(new Set(seen).size).toBe(seen.length);
    for (const item of remoteItems) expect(seen).toContain(item.id);
    expect(seen.filter(id => id.startsWith("matrix:")).length).toBeGreaterThan(0);
    expect((await app.request("/api/store/search?q=note&cursor=bm90LWpzb24")).status).toBe(400);
  });

  // Codex r4 P1-13. Fault: a search the platform did not answer reading as a finished search, so
  // an outage with no bundled match is shown as "no app does this".
  it("marks a search the platform did not answer as incomplete, keeps the bundled matches, and never marks a finished empty search", async () => {
    let down = true;
    const platform = createStorePlatformClient({ url: "http://platform.test", fetchImpl: async url => {
      if (down) return new Response("", { status: 503 });
      const match = new URL(String(url)).searchParams.get("match") === "any" ? "any" : "all";
      return Response.json({ items: [], nextCursor: null, asOf: new Date().toISOString(), stale: false, match } satisfies StoreSearchPage);
    } });
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
    registerStoreRoutes(app, { homePath: "/x", ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform,
      gallery: { async list(): Promise<GalleryAppListing[]> { return gallery.apps.map(a => ({ ...a, installed: false })); }, async install() { throw new Error("unused"); } } });
    const page = async (qs: string) => StoreSearchPageSchema.parse(await (await app.request(`/api/store/search?${qs}`)).json());

    const outage = await page("q=stripe");
    expect(outage.incomplete).toBe(true);
    expect(outage.nextCursor).toBeNull();
    expect(outage.items.map(item => item.listing.slug)).toEqual(expect.arrayContaining(["revenue", "cashflow"]));
    const outageEmpty = await page("q=qqqzzz");
    expect(outageEmpty).toMatchObject({ items: [], incomplete: true });

    down = false;
    const finishedEmpty = await page("q=qqqzzz");
    expect(finishedEmpty.items).toEqual([]);
    expect(finishedEmpty.incomplete ?? false).toBe(false);
    expect((await page("q=stripe")).incomplete ?? false).toBe(false);
  });

  // Codex r5 (r4 P1-13 still open). Fault: an outage on a later page ending the list with no way
  // to continue, so "Show more" turns a truncated list into a finished one.
  it("keeps a continuation when the platform fails on a later page, and the retry resumes without losing or repeating results", async () => {
    const remoteItems: StoreListing[] = Array.from({ length: 60 }, (_, i) => ({
      id: `pub${i}:memo-${i}`, slug: `memo-${i}`, kind: "app", name: `Zzmemo ${i}`, tagline: "Memos", description: "Memo app", category: "work",
      icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "x" }, firstParty: false, version: "1.0.0", rating: { average: 0, count: 0 }, installCount: 0,
      worksWith: [], highlights: [], publishedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z",
    }));
    let down = false;
    const platform = createStorePlatformClient({ url: "http://platform.test", fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname !== "/api/store/v2/search") return Response.json({ items: [], nextCursor: null, asOf: new Date().toISOString(), stale: false });
      if (down) return new Response("", { status: 503 });
      const pageNo = Number(u.searchParams.get("cursor") ?? "0");
      const result: StoreSearchPage = { items: remoteItems.slice(pageNo * 24, pageNo * 24 + 24).map(listing => ({ listing: { ...listing, installed: false }, matched: ["name"] })), nextCursor: pageNo * 24 + 24 < remoteItems.length ? String(pageNo + 1) : null, asOf: new Date().toISOString(), stale: false, match: "all" };
      return Response.json(result);
    } });
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
    registerStoreRoutes(app, { homePath: "/x", ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform,
      gallery: { async list(): Promise<GalleryAppListing[]> { return gallery.apps.map(a => ({ ...a, installed: false })); }, async install() { throw new Error("unused"); } } });
    const page = async (cursor: string | null) => StoreSearchPageSchema.parse(await (await app.request(`/api/store/search?q=zzmemo${cursor ? `&cursor=${cursor}` : ""}`)).json());

    const first = await page(null);
    expect(first.items).toHaveLength(24);
    expect(first.nextCursor).toBeTruthy();
    down = true;
    const failed = await page(first.nextCursor);
    expect(failed.incomplete).toBe(true);
    expect(failed.nextCursor).toBeTruthy();
    down = false;
    const seen = [...first.items, ...failed.items].map(item => item.listing.id);
    let cursor = failed.nextCursor;
    for (let i = 0; cursor && i < 10; i += 1) {
      const next = await page(cursor);
      expect(next.incomplete ?? false).toBe(false);
      seen.push(...next.items.map(item => item.listing.id));
      cursor = next.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.toSorted()).toEqual(remoteItems.map(item => item.id).toSorted());
  });
});
