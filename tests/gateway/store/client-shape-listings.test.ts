import { Hono } from "hono";
import { z } from "zod/v4";
import { describe, expect, it } from "vitest";
import {
  STORE_CLIENT_SHAPE_CURRENT, STORE_CLIENT_SHAPE_HEADER, StoreCatalogPageSchema, StoreHomeSchema, StoreListingAnalyticsSchema, StoreListingViewSchema, StoreSearchPageSchema,
  type StoreListing, type StoreListingAnalytics,
} from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createListingAnalyticsReader } from "../../../packages/gateway/src/store/listing-analytics.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";

/**
 * ENG-764 Codex r11 P2-1. Outcome: the Store's home, browse, search, listing page and publisher
 * analytics open for a client that reads the first answer shape, on a computer that reads the
 * second from the platform.
 * Fault: the gateway asks the platform for `releasedAt` (listings) and `timeZone` (analytics) and
 * passed both on to every client. A client that does not say it reads them gets the first shape,
 * which has neither, and a strict reader of that shape rejected all five answers.
 */
const RELEASED = "2026-12-08T10:00:00.000Z";
const LISTING = "aaaaaaaaaaaa:garden-planner";
const listing: StoreListing = {
  id: LISTING, slug: "garden-planner", kind: "app", name: "Garden Planner", tagline: "Plan your garden", description: "Plan your garden.", category: "home-life",
  icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "sam" }, firstParty: false, version: "1.2.0", rating: { average: 4.5, count: 10 }, installCount: 120,
  worksWith: [{ id: "stripe", name: "Stripe", optional: false, actions: ["list_invoices"] }], highlights: [],
  publishedAt: "2026-12-07T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z", releasedAt: RELEASED,
};
const report: StoreListingAnalytics = {
  listingId: LISTING, days: 7, timeZone: "UTC", installs: { total: 3, change: null },
  daily: Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-0${i + 1}`, installs: i === 6 ? 3 : 0 })),
  sources: [{ label: "Other", share: 1 }], latestRatings: [],
};
const AS_OF = "2026-12-08T00:00:00.000Z";

/** The answers as a client reads the first shape: no `releasedAt` on a listing, no `timeZone` on a report. */
const FirstListingSchema = StoreListingViewSchema.omit({ releasedAt: true }).strict();
const firstSection = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), items: z.array(FirstListingSchema) }),
  z.strictObject({ status: z.literal("error") }),
  z.strictObject({ status: z.literal("hidden") }),
]);
const FirstHomeSchema = StoreHomeSchema.extend({
  featured: FirstListingSchema.nullable(),
  sections: z.strictObject({ topApps: firstSection, newThisWeek: firstSection, madeByMatrix: firstSection }),
  forYouCandidates: z.array(FirstListingSchema),
});
const FirstCatalogPageSchema = StoreCatalogPageSchema.extend({ items: z.array(FirstListingSchema) });
const FirstSearchPageSchema = StoreSearchPageSchema.extend({ items: z.array(z.strictObject({ listing: FirstListingSchema, matched: z.array(z.string()) })) });
const FirstAnalyticsSchema = StoreListingAnalyticsSchema.omit({ timeZone: true }).strict();

/** The real gateway routes, platform client and analytics reader; the platform answers in its second shape. */
function build(): Hono {
  const fetchImpl: typeof fetch = async url => {
    const path = decodeURIComponent(new URL(String(url)).pathname);
    if (path.endsWith("/analytics")) return Response.json(report);
    if (path.endsWith("/search")) return Response.json({ items: [{ listing: { ...listing, installed: false }, matched: ["name"] }], nextCursor: null, asOf: AS_OF, stale: false, match: "all" });
    if (path.includes("/listings/")) return Response.json(listing);
    return Response.json({ items: [listing], nextCursor: null, asOf: AS_OF, stale: false });
  };
  const machine = { token: "machine-token", handle: "maya" };
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  registerStoreRoutes(app, {
    homePath: "/nonexistent", ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv,
    gallery: { async list() { return []; }, async install() { throw new Error("not used"); } },
    platform: createStorePlatformClient({ url: "http://platform.test", fetchImpl }),
    listingAnalytics: createListingAnalyticsReader({ url: "http://platform.test", machine, fetchImpl }),
  });
  return app;
}
const CURRENT = { [STORE_CLIENT_SHAPE_HEADER]: STORE_CLIENT_SHAPE_CURRENT };
const read = async (app: Hono, path: string, headers: Record<string, string> = {}): Promise<unknown> => {
  const res = await app.request(path, { headers });
  expect(res.status, path).toBe(200);
  return res.json();
};

describe("the listing and analytics answers the gateway gives a Store client", () => {
  it("home carries a release date only for a client that reads it", async () => {
    const app = build();
    const first = FirstHomeSchema.safeParse(await read(app, "/api/store/catalog/home"));
    expect(first.error?.issues).toBeUndefined();
    expect(first.data?.forYouCandidates.map(item => item.id)).toEqual([LISTING]);

    const current = StoreHomeSchema.parse(await read(app, "/api/store/catalog/home", CURRENT));
    expect(current.featured?.releasedAt).toBe(RELEASED);
    expect(current.forYouCandidates.map(item => item.releasedAt)).toEqual([RELEASED]);
    if (current.sections.topApps.status !== "ok") throw new Error("unreachable");
    expect(current.sections.topApps.items.map(item => item.releasedAt)).toEqual([RELEASED]);
  });

  it("browse carries a release date only for a client that reads it", async () => {
    const app = build();
    const first = FirstCatalogPageSchema.safeParse(await read(app, "/api/store/catalog"));
    expect(first.error?.issues).toBeUndefined();
    expect(first.data?.items.map(item => item.id)).toEqual([LISTING]);

    const current = await read(app, "/api/store/catalog", CURRENT) as { items: { releasedAt?: string }[] };
    expect(current.items.map(item => item.releasedAt)).toEqual([RELEASED]);
  });

  it("search carries a release date only for a client that reads it", async () => {
    const app = build();
    const first = FirstSearchPageSchema.safeParse(await read(app, "/api/store/search?q=garden"));
    expect(first.error?.issues).toBeUndefined();
    expect(first.data?.items.map(item => item.listing.id)).toEqual([LISTING]);

    const current = StoreSearchPageSchema.parse(await read(app, "/api/store/search?q=garden", CURRENT));
    expect(current.items.map(item => item.listing.releasedAt)).toEqual([RELEASED]);
  });

  it("a listing page carries a release date only for a client that reads it", async () => {
    const app = build();
    const path = `/api/store/listings/${encodeURIComponent(LISTING)}`;
    const first = FirstListingSchema.safeParse(await read(app, path));
    expect(first.error?.issues).toBeUndefined();
    expect(first.data?.version).toBe("1.2.0");

    expect(StoreListingViewSchema.parse(await read(app, path, CURRENT)).releasedAt).toBe(RELEASED);
    // Any value but the current one is a client this gateway does not know: the first shape.
    expect(FirstListingSchema.safeParse(await read(app, path, { [STORE_CLIENT_SHAPE_HEADER]: "3" })).success).toBe(true);
  });

  it("a publisher's analytics name their time zone only for a client that reads it", async () => {
    const app = build();
    const path = `/api/store/publisher/listings/${encodeURIComponent(LISTING)}/analytics?days=7`;
    const first = FirstAnalyticsSchema.safeParse(await read(app, path));
    expect(first.error?.issues).toBeUndefined();
    expect(first.data?.installs.total).toBe(3);

    expect(StoreListingAnalyticsSchema.parse(await read(app, path, CURRENT)).timeZone).toBe("UTC");
  });
});
