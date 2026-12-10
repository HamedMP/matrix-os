import { describe, expect, it } from "vitest";
import type { StoreListing, StoreListingAnalytics } from "../../../packages/contracts/src/store/index.js";
import { createListingAnalyticsReader } from "../../../packages/gateway/src/store/listing-analytics.js";
import { createStorePlatformClient, type StorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";

/**
 * ENG-764 Codex r9 P1-3 (gateway half). Outcome: the Store keeps working on a computer whichever
 * of the platform and the gateway is deployed first.
 * Fault: the platform added fields to its answers (`releasedAt` on listings, `timeZone` on
 * analytics) and gateways already deployed read those answers strictly, so a platform-first
 * rollout took catalog, search, detail and analytics away from them. The platform now adds the
 * fields only for a gateway that says it reads them (`x-matrix-store-shape: 2`); this gateway
 * says so on every Store request, and reads both shapes.
 */
const LISTING = "aaaaaaaaaaaa:garden-planner";
const listing: StoreListing = {
  id: LISTING, slug: "garden-planner", kind: "app", name: "Garden Planner", tagline: "Plan your garden", description: "Plan your garden.", category: "home-life",
  icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "sam" }, firstParty: false, version: "1.2.0", rating: { average: 0, count: 0 }, installCount: 0,
  worksWith: [], highlights: [], publishedAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z",
};
const report: StoreListingAnalytics = {
  listingId: LISTING, days: 7, installs: { total: 3, change: null },
  daily: Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-0${i + 1}`, installs: i === 6 ? 3 : 0 })),
  sources: [{ label: "Other", share: 1 }], latestRatings: [],
};
const machine = { token: "machine-token", handle: "maya", runtimeSlot: "primary" };

describe("the response shape this gateway asks the platform for", () => {
  it("every Store request to the platform says it reads shape 2", async () => {
    const seen: { path: string; shape: string | null }[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      seen.push({ path: new URL(String(url)).pathname, shape: new Headers(init?.headers).get("x-matrix-store-shape") });
      return Response.json({});
    };
    const client = createStorePlatformClient({ url: "http://platform.test", machine, fetchImpl });
    const calls: { [K in keyof Required<StorePlatformClient>]: () => Promise<unknown> } = {
      catalog: () => client.catalog({}), listing: () => client.listing(LISTING), search: () => client.search!({ q: "garden" }),
      reviews: () => client.reviews!(LISTING), setRating: () => client.setRating!(LISTING, { stars: 5 } as never),
      recordInstall: () => client.recordInstall!(LISTING, "other"), recordUninstall: () => client.recordUninstall!(LISTING),
      submit: () => client.submit!({} as never), publisherListings: () => client.publisherListings!(), artifact: () => client.artifact!(LISTING),
      lookup: () => client.lookup!([LISTING]), keys: () => client.keys!(), killList: () => client.killList!(), storeSwitches: () => client.storeSwitches!(),
      orgs: () => client.orgs!(), orgStore: () => client.orgStore!("org_acme"), orgGate: () => client.orgGate!("org_acme", LISTING), orgAction: () => client.orgAction!("org_acme", {} as never),
    };
    // The answers are empty objects: most calls reject them, which is not what is looked at here.
    for (const call of Object.values(calls)) await call().catch(() => undefined);
    await createListingAnalyticsReader({ url: "http://platform.test", machine, fetchImpl })(LISTING).catch(() => undefined);

    expect(seen).toHaveLength(Object.keys(calls).length + 1);
    expect(seen.filter(request => request.shape !== "2")).toEqual([]);
  });

  it.each([
    ["a platform from before the new fields", {}, {}],
    ["a platform that adds them for this gateway", { releasedAt: "2026-12-08T00:00:00.000Z" }, { timeZone: "UTC" as const }],
  ])("reads the listing and the analytics of %s", async (_platform, listingExtra, reportExtra) => {
    const client = createStorePlatformClient({ url: "http://platform.test", machine, fetchImpl: async () => Response.json({ ...listing, ...listingExtra }) });
    expect(await client.listing(LISTING)).toEqual({ ...listing, ...listingExtra });
    const page = { items: [{ ...listing, ...listingExtra }], nextCursor: null, asOf: "2026-12-08T00:00:00.000Z", stale: false };
    const browsing = createStorePlatformClient({ url: "http://platform.test", machine, fetchImpl: async () => Response.json(page) });
    expect(await browsing.catalog({})).toEqual(page);
    const reader = createListingAnalyticsReader({ url: "http://platform.test", machine, fetchImpl: async () => Response.json({ ...report, ...reportExtra }) });
    expect(await reader(LISTING, 7)).toEqual({ ...report, ...reportExtra });
  });
});
