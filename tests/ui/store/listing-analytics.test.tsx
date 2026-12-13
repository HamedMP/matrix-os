// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoreListingAnalytics, StorePublisherListing } from "../../../packages/contracts/src/store/index.js";
import { StoreListingAnalyticsView } from "../../../packages/ui/src/store/StoreListingAnalytics.js";
import { YourListings } from "../../../packages/ui/src/store/YourListings.js";
import type { StoreClient } from "../../../packages/ui/src/store/store-port.js";

afterEach(cleanup);

const listing: StorePublisherListing = {
  listingId: "aaaaaaaaaaaa:garden-planner", slug: "garden-planner", name: "Garden Planner", visibility: "public", status: "live",
  installCount: 1284, rating: { average: 4.7, count: 96 },
  latest: { versionId: "aaaaaaaaaaaa:garden-planner@1.0.0", version: "1.0.0", state: "live", reviewRequired: true, submittedAt: "2026-12-08T10:02:00.000Z", decidedAt: "2026-12-08T16:40:00.000Z", checks: [], review: null },
  live: { versionId: "aaaaaaaaaaaa:garden-planner@1.0.0", version: "1.0.0", publishedAt: "2026-12-08T16:40:00.000Z" },
} as StorePublisherListing;

const analytics: StoreListingAnalytics = {
  listingId: listing.listingId, days: 30,
  installs: { total: 1284, change: 0.18 },
  daily: Array.from({ length: 30 }, (_, i) => ({ date: new Date(Date.UTC(2026, 10, 8 + i)).toISOString().slice(0, 10), installs: 10 + i })),
  sources: [{ label: "Search", share: 0.46 }, { label: "Home & life category", share: 0.31 }, { label: "Made for you", share: 0.15 }, { label: "Your link", share: 0.08 }],
  latestRatings: [{ stars: 5, text: "Finally know when to water.", at: "2026-12-06T09:00:00.000Z" }, { stars: 4, text: "Wish it had more fruit trees.", at: "2026-12-03T09:00:00.000Z" }],
};

describe("Your listings → Analytics", () => {
  it("offers Analytics only for a live listing and opens it", async () => {
    const draftListing = { ...listing, listingId: "aaaaaaaaaaaa:board-notes", slug: "board-notes", name: "Board Notes", status: "draft" } as StorePublisherListing;
    const client = { publisherListings: async () => [listing, draftListing] } as unknown as StoreClient;
    const onAnalytics = vi.fn();
    render(<YourListings client={client} onAnalytics={onAnalytics} />);
    fireEvent.click(await screen.findByRole("button", { name: "Analytics for Garden Planner" }));
    expect(onAnalytics).toHaveBeenCalledWith(listing);
    expect(screen.queryByRole("button", { name: "Analytics for Board Notes" })).toBeNull();
  });
});

describe("Listing analytics (Figma 79.19)", () => {
  it("shows the live banner, installs with their change, the rating, installs by day, sources and latest ratings", () => {
    const onNewVersion = vi.fn();
    render(<StoreListingAnalyticsView listing={listing} analytics={{ status: "ready", value: analytics }} onBack={() => undefined} onNewVersion={onNewVersion} />);
    expect(screen.getByText("Garden Planner is live in the Matrix Store")).toBeTruthy();
    expect(screen.getByText(/version 1\.0\.0 · Public$/)).toBeTruthy();
    const installs = screen.getByRole("region", { name: "Installs" });
    expect(within(installs).getByText("1,284")).toBeTruthy();
    expect(within(installs).getByText("+18% vs the previous 30 days")).toBeTruthy();
    const rating = screen.getByRole("region", { name: "Rating" });
    expect(within(rating).getByText("4.7")).toBeTruthy();
    expect(within(rating).getByText("96 ratings")).toBeTruthy();
    expect(screen.getByRole("img", { name: /Installs by day/ }).querySelectorAll("[data-bar]")).toHaveLength(30);
    const sources = screen.getByRole("region", { name: "Where installs came from" });
    expect(within(sources).getAllByRole("listitem").map(li => li.textContent)).toEqual(["Search46%", "Home & life category31%", "Made for you15%", "Your link8%"]);
    const ratings = screen.getByRole("region", { name: "Latest ratings" });
    expect(within(ratings).getByText(/Finally know when to water\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New version" }));
    expect(onNewVersion).toHaveBeenCalledOnce();
  });

  // Codex r7 P1-8. Fault: v1 live and v2 rejected showed "version 2" with its rejection date as Published.
  it("the banner names the live release, not the newest submission", () => {
    const rejected = { ...listing.latest!, versionId: "aaaaaaaaaaaa:garden-planner@1.1.0", version: "1.1.0", state: "rejected", decidedAt: "2026-12-09T09:00:00.000Z" };
    render(<StoreListingAnalyticsView listing={{ ...listing, latest: rejected } as StorePublisherListing} analytics={{ status: "ready", value: analytics }} onBack={() => undefined} />);
    expect(screen.getByText(/version 1\.0\.0 · Public$/)).toBeTruthy();
    expect(screen.queryByText(/1\.1\.0/)).toBeNull();
  });

  // Codex r7 P1-7. Fault: a failed or pending read showed "not recorded yet", as if there were no data.
  it("says analytics are loading, and that they couldn't load with Try again, instead of not recorded", () => {
    const retry = vi.fn();
    const { rerender } = render(<StoreListingAnalyticsView listing={listing} analytics={{ status: "loading" }} onBack={() => undefined} onRetry={retry} />);
    expect(screen.queryByText("Matrix hasn't recorded this for your listing yet.")).toBeNull();
    expect(screen.getByRole("region", { name: "Installs by day" }).getAttribute("aria-busy")).toBe("true");
    rerender(<StoreListingAnalyticsView listing={listing} analytics={{ status: "error", code: "unavailable" }} onBack={() => undefined} onRetry={retry} />);
    expect(screen.queryByText("Matrix hasn't recorded this for your listing yet.")).toBeNull();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Analytics couldn't load.");
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  // Codex r8 P2-3. Fault: a month with no installs drew 30 minimum-height bars, as if there were some.
  it("a window with no installs says so instead of drawing a chart", () => {
    const quiet = { ...analytics, installs: { total: 0, change: null }, daily: analytics.daily.map(day => ({ ...day, installs: 0 })) };
    render(<StoreListingAnalyticsView listing={listing} analytics={{ status: "ready", value: quiet }} onBack={() => undefined} />);
    expect(screen.queryByRole("img", { name: /Installs by day/ })).toBeNull();
    expect(screen.getByText("No installs in the last 30 days.")).toBeTruthy();
  });

  // Codex r9 P2-3 follow-up. Fault: this week's installs and small sources fold into "Other" for
  // privacy, which read as if people found the app somewhere else.
  it("says what Other holds when the sources include it, and nothing when they don't", () => {
    const folded = { ...analytics, sources: [{ label: "Search", share: 0.6 }, { label: "Other", share: 0.4 }] };
    const { rerender } = render(<StoreListingAnalyticsView listing={listing} analytics={{ status: "ready", value: folded }} onBack={() => undefined} />);
    const sources = screen.getByRole("region", { name: "Where installs came from" });
    expect(within(sources).getByText("Other includes this week's installs and small groups, which aren't broken down so installers stay private.")).toBeTruthy();
    rerender(<StoreListingAnalyticsView listing={listing} analytics={{ status: "ready", value: analytics }} onBack={() => undefined} />);
    expect(screen.queryByText(/Other includes/)).toBeNull();
  });

  it("a live listing without a version record still renders its banner", () => {
    render(<StoreListingAnalyticsView listing={{ ...listing, latest: null, live: null } as unknown as StorePublisherListing} analytics={{ status: "ready", value: analytics }} onBack={() => undefined} />);
    expect(screen.getByText("Garden Planner is live in the Matrix Store")).toBeTruthy();
    expect(screen.getByText("Public")).toBeTruthy();
  });

  it("without analytics it shows the listing's own totals and says the rest isn't recorded yet, never zeros", () => {
    render(<StoreListingAnalyticsView listing={listing} analytics={{ status: "ready", value: null }} onBack={() => undefined} />);
    const installs = screen.getByRole("region", { name: "Installs" });
    expect(within(installs).getByText("1,284")).toBeTruthy();
    expect(within(installs).getByText("All time")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /Installs by day/ })).toBeNull();
    expect(screen.getAllByText("Matrix hasn't recorded this for your listing yet.").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole("button", { name: "New version" })).toBeNull();
  });
});
