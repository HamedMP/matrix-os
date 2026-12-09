import { describe, expect, it } from "vitest";
import type { StorePublisherListing } from "../../../packages/contracts/src/store/index.js";
import { listingStateLine } from "../../../packages/ui/src/store/listing-state.js";

const base = (latest: StorePublisherListing["latest"], extra: Partial<StorePublisherListing> = {}): StorePublisherListing => ({
  listingId: "l", slug: "garden", name: "Garden", visibility: "public", status: "draft", installCount: 0, rating: { average: 0, count: 0 }, live: null, latest, ...extra,
});
const v = (state: NonNullable<StorePublisherListing["latest"]>["state"], extra: Partial<NonNullable<StorePublisherListing["latest"]>> = {}) => ({
  versionId: "v", version: "1.1.0", state, reviewRequired: true, submittedAt: "2026-12-08T03:00:00.000Z", decidedAt: null, checks: [], review: null, ...extra,
});

describe("Your listings states (79.20, R-PS-1/R-PS-2)", () => {
  it("live shows version, visibility, installs and a rating only when one exists", () => {
    expect(listingStateLine(base(v("live"), { status: "live", installCount: 1 }))).toEqual({ label: "Live", detail: "v1.1.0 · Public · 1 install", tone: "live" });
    expect(listingStateLine(base(v("live"), { status: "live", installCount: 12, rating: { average: 4.5, count: 2 } })).detail).toBe("v1.1.0 · Public · 12 installs · ★ 4.5");
  });
  it.each([["org", "Org only"], ["link", "Link only"]] as const)("a live %s-only listing is not called Live: nobody else can install it yet (Codex P0-4)", (visibility, label) => {
    expect(listingStateLine(base(v("live"), { status: "live", visibility, installCount: 1 }))).toEqual({ label: "Not available yet", detail: `v1.1.0 · ${label} · Coming soon`, tone: "pending" });
  });
  it("a new version on a live listing says live users keep the current version", () => {
    expect(listingStateLine(base(v("checks"), { status: "live" })).label).toBe("New version pending");
    expect(listingStateLine(base(v("checks"))).label).toBe("Automatic checks");
  });
  it("rejected shows the rule and reason, or the failed checks; a reviewer reply is labelled as such", () => {
    expect(listingStateLine(base(v("rejected", { review: { decision: "rejected", ruleId: "2.1", message: "Ask only for the data the app needs" } }))).detail).toBe("Rule 2.1 · Ask only for the data the app needs");
    expect(listingStateLine(base(v("rejected", { checks: [{ checkId: "secret_rescan", status: "failed", detail: "" }] }))).detail).toBe("Failed: secret rescan");
    expect(listingStateLine(base(v("rejected", { review: { decision: "changes_requested", ruleId: null, message: "Add screenshots" } }))).label).toBe("Reviewer replied");
  });
});
