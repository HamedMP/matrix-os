// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { StoreListingView, StoreSearchPage } from "../../../packages/contracts/src/store/index.js";
import { StoreSearchPageView } from "../../../packages/ui/src/store/StoreSearch.js";

afterEach(() => cleanup());

function listing(i: number): StoreListingView {
  return {
    id: `pub:note-${i}`, slug: `note-${i}`, kind: "app", name: `Note ${i}`, tagline: "Notes", description: "Notes", category: "work",
    icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "x" }, firstParty: false, version: "1.0.0", rating: { average: 0, count: 0 },
    installCount: 0, worksWith: [], highlights: [], publishedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z", installed: false,
  };
}
const page = (from: number, next: string | null): StoreSearchPage => ({ items: [0, 1].map(i => ({ listing: listing(from + i), matched: ["name"] })), nextCursor: next, asOf: "2026-12-08T00:00:00.000Z", stale: false, match: "all" });

describe("Store paging (Greptile #4111)", () => {
  it("search follows nextCursor with Show more instead of dropping results", async () => {
    const cursors: string[] = [];
    const fetchMore = async (cursor: string) => { cursors.push(cursor); return cursor === "c1" ? page(2, "c2") : page(4, null); };
    const noop = () => undefined;
    render(<StoreSearchPageView q="note" state={{ status: "ready", page: page(0, "c1") }} retry={noop} filters={{ category: null, worksWith: [], readyFirst: false }} setFilters={noop}
      inventory={null} iconUrl={() => ""} onBuild={noop} actions={{ onSelect: noop, onGet: noop, onOpen: noop }} fetchMore={fetchMore} />);
    expect(screen.getByText("Note 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByText("Note 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByText("Note 5")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show more" })).toBeNull());
    expect(cursors).toEqual(["c1", "c2"]);
  });
  // Codex r7 P2-2. Fault: Close matches showed the first six of a page and offered no way to the rest.
  it("Close matches shows every match the Store returned and continues with Show more", async () => {
    const seven: StoreSearchPage = { items: Array.from({ length: 7 }, (_, i) => ({ listing: listing(i), matched: ["name"] as const })).map(item => ({ ...item, matched: [...item.matched] })), nextCursor: "c1", asOf: "2026-12-08T00:00:00.000Z", stale: false, match: "any" };
    const cursors: string[] = [];
    const fetchMore = async (cursor: string): Promise<StoreSearchPage> => { cursors.push(cursor); return { ...page(7, null), match: "any" }; };
    const noop = () => undefined;
    render(<StoreSearchPageView q="note chess" state={{ status: "ready", page: seven }} retry={noop} filters={{ category: null, worksWith: [], readyFirst: false }} setFilters={noop}
      inventory={null} iconUrl={() => ""} onBuild={noop} actions={{ onSelect: noop, onGet: noop, onOpen: noop }} fetchMore={fetchMore} />);
    const region = screen.getByRole("region", { name: "Close matches" });
    expect(screen.getByRole("button", { name: "Note 6 details" })).toBeTruthy();
    expect(region.querySelectorAll("li")).toHaveLength(7);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByRole("button", { name: "Note 8 details" })).toBeTruthy();
    expect(cursors).toEqual(["c1"]);
  });
});
