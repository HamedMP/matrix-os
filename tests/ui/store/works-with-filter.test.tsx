// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { firstPartyListingFromGalleryApp, type StoreHome } from "../../../packages/contracts/src/store/index.js";
import { StoreSearchPageView } from "../../../packages/ui/src/store/StoreSearch.js";
import { storeConnectedServices } from "../../../packages/ui/src/store/toolbar-services.js";

afterEach(cleanup);

const noop = () => undefined;
const actions = { onSelect: noop, onGet: noop, onOpen: noop };

describe("Works with filter (Codex r6 P1-3)", () => {
  it("Discover offers only integrations some listing uses, under the name the listings carry", () => {
    const planner = { ...firstPartyListingFromGalleryApp({ id: "planner", name: "Planner", category: "Work", description: "d", tagline: "t", icon: "planner", accent: "forest", services: [{ id: "gmail", name: "Gmail", actions: ["read"] }], highlights: [] }, "2026-12-01T00:00:00.000Z"), installed: false };
    const home: StoreHome = { featured: null, sections: { topApps: { status: "ok", items: [planner] }, newThisWeek: { status: "hidden" }, madeByMatrix: { status: "hidden" } }, forYouCandidates: [], asOf: "2026-12-08T01:00:00.000Z", stale: false };
    const inventory = ["gmail", "zendesk", "fathom"].map(service => ({ service, status: "active" }));
    expect(storeConnectedServices(home, inventory)).toEqual([{ id: "gmail", name: "Gmail" }]);
  });

  it("the results page shows every active Works with filter as a removable chip, even past the first eight connections", () => {
    const setFilters = vi.fn();
    const inventory = Array.from({ length: 10 }, (_, i) => ({ service: `svc${i}`, status: "active" }));
    render(<StoreSearchPageView q="notes" state={{ status: "loading" }} retry={noop} filters={{ category: null, worksWith: ["svc9"], readyFirst: false }} setFilters={setFilters}
      inventory={inventory} iconUrl={() => ""} onBuild={noop} actions={actions} />);
    fireEvent.click(screen.getByRole("button", { name: "Works with svc9", pressed: true }));
    expect(setFilters).toHaveBeenCalledWith({ category: null, worksWith: [], readyFirst: false });
  });
});
