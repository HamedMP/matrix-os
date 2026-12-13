import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { StoreListingAnalyticsSchema, type StoreListingAnalytics } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createListingAnalyticsReader } from "../../../packages/gateway/src/store/listing-analytics.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";

const LISTING = "aaaaaaaaaaaa:garden-planner";
const report: StoreListingAnalytics = {
  listingId: LISTING, days: 30, installs: { total: 22, change: 1 },
  daily: Array.from({ length: 30 }, (_, i) => ({ date: new Date(Date.UTC(2026, 10, 10 + i)).toISOString().slice(0, 10), installs: i === 29 ? 6 : 0 })),
  sources: [{ label: "Search", share: 0.545 }, { label: "Other", share: 0.455 }],
  latestRatings: [{ stars: 5, text: "Finally know when to water.", at: "2026-12-06T09:00:00.000Z" }],
};

/** The real gateway routes and analytics reader; only the platform's HTTP answer is scripted. */
function build(platform: ((url: URL, init: RequestInit) => Response) | null, userId = "owner") {
  const calls: { url: URL; init: RequestInit }[] = [];
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, userId); await next(); });
  registerStoreRoutes(app, {
    homePath: "/nonexistent", ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform: null,
    gallery: { async list() { return []; }, async install() { throw new Error("not used"); } },
    listingAnalytics: platform && createListingAnalyticsReader({
      url: "http://platform.test", machine: { token: "machine-token", handle: "maya", runtimeSlot: "primary" },
      fetchImpl: async (url, init) => { calls.push({ url: new URL(String(url)), init: init ?? {} }); return platform(new URL(String(url)), init ?? {}); },
    }),
  });
  const get = (path = `${encodeURIComponent(LISTING)}/analytics`) => app.request(`/api/store/publisher/listings/${path}`);
  return { get, calls };
}

// Codex r7 P1-7. Outcome: a publisher opening a listing's analytics gets the platform's report.
// Fault: the computer had no route for it, so both hosts showed "Matrix hasn't recorded this".
describe("gateway store: listing analytics for the owner (R-PS-3)", () => {
  it("returns the platform's report, asked for as this computer with a timeout and no redirects", async () => {
    const { get, calls } = build(() => Response.json(report));
    const res = await get();
    expect(res.status).toBe(200);
    expect(StoreListingAnalyticsSchema.parse(await res.json())).toEqual(report);
    expect(calls).toHaveLength(1);
    expect(decodeURIComponent(calls[0]!.url.pathname)).toBe(`/internal/containers/maya/store/publisher/listings/${LISTING}/analytics`);
    expect(calls[0]!.url.searchParams.get("runtimeSlot")).toBe("primary");
    expect(calls[0]!.url.searchParams.has("days")).toBe(false);
    expect(calls[0]!.init).toMatchObject({ method: "GET", redirect: "error", headers: { authorization: "Bearer machine-token" } });
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("passes a chosen window on, and refuses a bad id or window before asking the platform", async () => {
    const { get, calls } = build(() => Response.json({ ...report, days: 7, daily: report.daily.slice(0, 7) }));
    expect((await get(`${encodeURIComponent(LISTING)}/analytics?days=7`)).status).toBe(200);
    expect(calls[0]!.url.searchParams.get("days")).toBe("7");
    for (const path of ["..%2Fetc/analytics", `${LISTING}/analytics?days=0`, `${LISTING}/analytics?days=91`, `${LISTING}/analytics?days=x`, `${LISTING}/analytics?days=7&days=30`]) {
      const refused = await get(path);
      expect(refused.status, path).toBe(400);
      expect(await refused.json()).toEqual({ error: "invalid_request" });
    }
    expect(calls).toHaveLength(1);
  });

  it("is owner-only", async () => {
    const { get, calls } = build(() => Response.json(report), "intruder");
    expect((await get()).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("keeps the platform's not_found, and turns an outage or a malformed report into unavailable", async () => {
    const notMine = await build(() => Response.json({ error: "not_found" }, { status: 404 })).get();
    expect([notMine.status, await notMine.json()]).toEqual([404, { error: "not_found" }]);
    for (const platform of [() => new Response("upstream exploded: pg 10.0.0.4", { status: 500 }), () => Response.json({ ...report, installers: ["user_1"] }), () => new Response("not json")]) {
      const failed = await build(platform).get();
      expect([failed.status, await failed.json()]).toEqual([503, { error: "unavailable" }]);
    }
  });

  it("answers unavailable, never an empty report, on a computer with no platform credential", async () => {
    const res = await build(null).get();
    expect([res.status, await res.json()]).toEqual([503, { error: "unavailable" }]);
  });
});
