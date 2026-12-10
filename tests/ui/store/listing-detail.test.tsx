// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { firstPartyListingFromGalleryApp, type StoreListingView } from "../../../packages/contracts/src/store/index.js";
import { StoreListingDetail } from "../../../packages/ui/src/store/StoreListingDetail.js";

afterEach(cleanup);

const base = firstPartyListingFromGalleryApp({ id: "invoice-chaser", name: "Invoice Chaser", category: "Money", description: "Watches invoices and Stripe; drafts nudges in your voice and sends on approval.", tagline: "Polite reminders for unpaid invoices.", icon: "invoice-chaser", accent: "forest", services: [], highlights: ["Overdue list", "Gentle, then firm"] }, "2026-12-02T00:00:00.000Z");
const listing: StoreListingView = {
  ...base,
  installed: false,
  creator: { kind: "person", name: "Maya Ruiz", handle: "maya", appCount: 6 },
  firstParty: false,
  version: "1.4.0",
  rating: { average: 4.8, count: 312 },
  installCount: 2140,
  worksWith: [
    { id: "gmail", name: "Gmail", optional: false, actions: ["read_threads", "send_draft"] },
    { id: "stripe", name: "Stripe", optional: false, actions: ["read_invoices"] },
    { id: "slack", name: "Slack", optional: true, actions: ["post_message"] },
  ],
};
const noop = () => undefined;
function renderDetail(overrides: Partial<React.ComponentProps<typeof StoreListingDetail>> = {}) {
  return render(<StoreListingDetail listing={listing} inventory={[{ service: "gmail", status: "active" }, { service: "stripe", status: "active" }]}
    iconUrl={() => ""} onGet={noop} onOpen={noop} share={null} reviews={<section aria-label="Reviews" />} {...overrides} />);
}

describe("Store app detail laid out as Figma 79.4", () => {
  it("heads the page with the creator and a meta line: rating, installs, version and category", () => {
    renderDetail();
    expect(screen.getByRole("heading", { level: 2, name: "Invoice Chaser" })).toBeTruthy();
    expect(screen.getByText("Maya Ruiz")).toBeTruthy();
    expect(screen.getByText("Independent creator · 6 apps")).toBeTruthy();
    const meta = screen.getByTestId("mxst-detail-meta");
    // Codex r6 P2: the aggregate counts star-only ratings too, so it says ratings.
    expect(meta.textContent).toBe("★ 4.8 · 312 ratings2.1k installsVersion 1.4.0Money");
  });

  it("an app nobody has rated says so instead of showing a zero rating", () => {
    renderDetail({ listing: { ...listing, rating: { average: 0, count: 0 }, installCount: 0 } });
    expect(screen.getByTestId("mxst-detail-meta").textContent).toBe("No ratings yetVersion 1.4.0Money");
  });

  it("lists each integration as a row with what the app does with it and its state, 2 of 3 connected", () => {
    renderDetail();
    expect(screen.getByRole("heading", { name: "Works with 2 of 3 connected" })).toBeTruthy();
    const rows = within(screen.getByRole("list", { name: "Integrations" })).getAllByRole("listitem");
    expect(rows.map(r => r.querySelector("strong")?.textContent)).toEqual(["Gmail", "Stripe", "Slack"]);
    expect(within(rows[0]!).getByText("Read threads · Send draft")).toBeTruthy();
    expect(within(rows[2]!).getByText("Post message · Optional")).toBeTruthy();
  });

  it("an unknown connection state shows the integration name only, never 'Status unknown' (copy pass P1)", () => {
    renderDetail({ inventory: undefined });
    expect(screen.queryByText(/Status unknown/i)).toBeNull();
    const chip = screen.getByLabelText("Gmail");
    expect(chip.textContent).toBe("Gmail");
    expect(screen.getByRole("heading", { name: "Works with" })).toBeTruthy();
  });

  it("puts Where it runs, Permissions and Version history in a side column", () => {
    renderDetail();
    const aside = screen.getByRole("complementary", { name: "About this app" });
    for (const name of ["Where it runs", "Permissions", "Version history"]) expect(within(aside).getByRole("heading", { name })).toBeTruthy();
    const permissions = within(within(aside).getByRole("region", { name: "Permissions" })).getAllByRole("listitem").map(li => li.textContent);
    expect(permissions).toEqual(["GmailRead threads · Send draft", "StripeRead invoices", "Slack (optional)Post message", "Its own database tablesIn your Matrix database"]);
    expect(within(aside).getByText("1.4.0")).toBeTruthy();
    expect(within(aside).getByText("Current")).toBeTruthy();
    // No date: the listing's updatedAt moves with a pending submission, not the live release (Codex r6 P2).
    expect(within(within(aside).getByRole("region", { name: "Version history" })).queryByText(/20\d\d/)).toBeNull();
  });

  // Codex r8 (r6 P2 partial): Current names when the live release came out, from the release itself.
  it("dates the current version from its live release", () => {
    renderDetail({ listing: { ...listing, releasedAt: "2026-12-03T10:00:00.000Z" } });
    const versions = screen.getByRole("region", { name: "Version history" });
    expect(within(versions).getByText("Released Dec 3, 2026")).toBeTruthy();
  });

  it("an app that uses no integrations has no Works with section and still lists its own tables", () => {
    renderDetail({ listing: { ...listing, worksWith: [] } });
    expect(screen.queryByRole("heading", { name: /^Works with/ })).toBeNull();
    const permissions = within(screen.getByRole("region", { name: "Permissions" })).getAllByRole("listitem");
    expect(permissions.map(li => li.textContent)).toEqual(["Its own database tablesIn your Matrix database"]);
  });
});
