// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { firstPartyListingFromGalleryApp, type StoreHome, type StoreListingView } from "../../../packages/contracts/src/store/index.js";
import { StoreView } from "../../../packages/ui/src/store/StoreView.js";
import { StoreRequestError, createStoreClient, type StorePort } from "../../../packages/ui/src/store/store-port.js";
import { StoreDiscover } from "../../../packages/ui/src/store/StoreDiscover.js";

afterEach(cleanup);

const base = firstPartyListingFromGalleryApp({ id: "folio", name: "Folio", category: "Money", description: "Receipts, organized.", tagline: "Calmer money", icon: "folio", accent: "forest", services: [], highlights: ["Totals"] }, "2026-12-01T00:00:00.000Z");
const installed: StoreListingView = { ...base, installed: true, launchPath: "apps/folio" };
const notInstalled: StoreListingView = { ...base, id: "matrix:notes", slug: "notes", name: "Notes", installed: false };
const home = (items: StoreListingView[]): StoreHome => ({ featured: null, sections: { topApps: { status: "ok", items }, newThisWeek: { status: "hidden" }, madeByMatrix: { status: "ok", items } }, forYouCandidates: [], asOf: "2026-12-08T01:00:00.000Z", stale: false });

function port(overrides: Partial<StorePort> = {}): StorePort & { ratings: unknown[] } {
  const ratings: unknown[] = [];
  return {
    ratings,
    flags: async () => ({ enabled: true }),
    home: async () => home([installed, notInstalled]),
    catalog: async () => ({ items: [], nextCursor: null, asOf: "2026-12-08T01:00:00.000Z", stale: false }),
    search: async () => ({ items: [], nextCursor: null, asOf: "2026-12-08T01:00:00.000Z", stale: false, match: "all" }),
    listing: async id => (id === installed.id ? installed : notInstalled),
    reviews: async () => ({ rating: { average: 0, count: 0 }, items: [], nextCursor: null }),
    installed: async () => ({ items: [], nextCursor: null, computer: { name: "Maya's Matrix" } }),
    publishApps: async () => ({ items: [] }),
    publisherListings: async () => ({ items: [], available: false }),
    updates: async () => ({ items: [] }),
    orgs: async () => ({ items: [] }),
    orgStore: async () => { throw new Error("unused"); },
    orgAction: async () => { throw new Error("unused"); },
    updateApp: async () => { throw new Error("unused"); },
    draftCreate: async () => { throw new Error("unused"); },
    draftGet: async () => { throw new Error("unused"); },
    draftPatch: async () => { throw new Error("unused"); },
    draftAction: async () => { throw new Error("unused"); },
    uninstall: async () => { throw new StoreRequestError("unavailable"); },
    restore: async () => undefined,
    setRating: async (_id, body) => { ratings.push(body); return { average: 4, count: 1 }; },
    connections: async () => [],
    iconUrl: () => "",
    openApp: () => undefined,
    buildWithMatrix: () => undefined,
    installPlan: async () => { throw new StoreRequestError("unavailable"); },
    installStart: async () => { throw new StoreRequestError("unavailable"); },
    installJob: async () => { throw new StoreRequestError("unavailable"); },
    connect: async () => "unavailable",
    ...overrides,
  };
}

describe("Store app detail (79.4) and offline (79.27)", () => {
  it("shows 'No ratings yet' instead of a zero rating, and lets an installer rate once with an optional review", async () => {
    const p = port();
    render(<StoreView port={p} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Folio details" }))[0]!);
    expect(await screen.findByText("No ratings yet.")).toBeTruthy();
    expect(screen.queryByText(/★ 0/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "4 stars" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Your review" }), { target: { value: "Works with my receipts" } });
    fireEvent.click(screen.getByRole("button", { name: "Save rating" }));
    await screen.findByText("Thanks, your rating is saved.");
    expect(p.ratings).toEqual([{ type: "rate", rating: 4, review: "Works with my receipts" }]);
  });

  it("someone who has not installed the app gets no rating control", async () => {
    render(<StoreView port={port()} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Notes details" }))[0]!);
    await screen.findByText("No ratings yet.");
    expect(screen.queryByRole("radiogroup", { name: "Your rating" })).toBeNull();
  });

  it("Share copies the listing's own link from the Store, never one put together from its name (Codex P1-14)", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    // Two publishers, one slug and no creator handle: only the Store's link tells them apart.
    const garden = (id: string): StoreListingView => ({ ...base, id, slug: "garden", name: "Garden", firstParty: false, creator: { kind: "person", name: "Sam" }, installed: false, permalink: `https://app.matrix-os.com/store/listing/${id}` });
    const [first, second] = [garden("aaaaaaaaaaaa:garden"), garden("bbbbbbbbbbbb:garden")];
    render(<StoreView port={port({ home: async () => home([first, second]), listing: async id => (id === first.id ? first : second) })} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Garden details" }))[1]!);
    fireEvent.click(await screen.findByRole("button", { name: "Share Garden" }));
    await screen.findByText("Link copied");
    expect(writeText.mock.calls).toEqual([["https://app.matrix-os.com/store/listing/bbbbbbbbbbbb:garden"]]);
  });

  it("a Store opened from a share link starts on that listing's detail, and Back goes to Discover (Codex r4 P1-14)", async () => {
    const asked: string[] = [];
    const shared: StoreListingView = { ...notInstalled, permalink: `https://app.matrix-os.com/store/listing/${notInstalled.id}` };
    render(<StoreView port={port({ listing: async id => { asked.push(id); return shared; } })} initialListingId={shared.id} />);
    expect(await screen.findByRole("button", { name: "Share Notes" })).toBeTruthy();
    expect(asked).toEqual([shared.id]);
    fireEvent.click(screen.getByRole("button", { name: "Back to Discover" }));
    expect((await screen.findAllByRole("button", { name: "Folio details" })).length).toBeGreaterThan(0);
  });

  it("an app this computer is too old for shows what it needs instead of Get; once installed it still opens (Codex P1-7)", async () => {
    const incompatible = { minVersion: "2026.12.2", currentVersion: "2026.12.1" };
    const openApp = vi.fn();
    render(<StoreView port={port({ openApp, listing: async id => (id === installed.id ? { ...installed, incompatible } : { ...notInstalled, incompatible }) })} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Notes details" }))[0]!);
    await screen.findByRole("heading", { name: "Notes" });
    expect(screen.getByText("Needs Matrix 2026.12.2 or newer · this computer runs 2026.12.1. Update it from Settings → System.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Get Notes" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Discover" }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Folio details" }))[0]!);
    await screen.findByRole("heading", { name: "Folio" });
    const detail = screen.getByRole("article");
    fireEvent.click(within(detail).getByRole("button", { name: "Open Folio" }));
    expect(openApp).toHaveBeenCalledWith("apps/folio", "Folio");
  });

  // Codex r5 (r4 P1-7 still open). Fault: a blocked listing that only describes where to update Matrix.
  // Codex r6 P1-6. Fault: the featured card had its own Get, so an incompatible release opened an
  // install dialog with directions only.
  it("a featured release this computer is too old for offers the system update instead of Get", async () => {
    const incompatible = { minVersion: "2026.12.2", currentVersion: "2026.12.1" };
    const updateSystem = vi.fn();
    const blocked = { ...notInstalled, incompatible };
    render(<StoreView port={port({ updateSystem, home: async () => ({ ...home([installed, blocked]), featured: blocked }) })} />);
    const hero = (await screen.findByRole("heading", { name: "Notes", level: 2 })).closest("section")!;
    expect(within(hero).queryByRole("button", { name: "Get" })).toBeNull();
    expect(within(hero).getByText("Needs Matrix 2026.12.2 or newer · this computer runs 2026.12.1.")).toBeTruthy();
    fireEvent.click(within(hero).getByRole("button", { name: "Open system update" }));
    expect(updateSystem).toHaveBeenCalledOnce();
  });

  it("a blocked listing offers this computer's system update where the host has one", async () => {
    const incompatible = { minVersion: "2026.12.2", currentVersion: "2026.12.1" };
    const updateSystem = vi.fn();
    render(<StoreView port={port({ updateSystem, listing: async () => ({ ...notInstalled, incompatible }) })} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Notes details" }))[0]!);
    await screen.findByRole("heading", { name: "Notes" });
    const detail = screen.getByRole("article");
    expect(within(detail).getByText("Needs Matrix 2026.12.2 or newer · this computer runs 2026.12.1.")).toBeTruthy();
    expect(within(detail).queryByRole("button", { name: "Get Notes" })).toBeNull();
    fireEvent.click(within(detail).getByRole("button", { name: "Open system update" }));
    expect(updateSystem).toHaveBeenCalledOnce();
  });

  it("a listing the Store gave no link for has no Share: a made-up link could open someone else's app", async () => {
    render(<StoreView port={port()} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Folio details" }))[0]!);
    await screen.findByRole("heading", { name: "Folio" });
    expect(screen.queryByRole("button", { name: "Share Folio" })).toBeNull();
  });

  it("going offline serves this computer's last home marked offline; a fresh client has nothing to fake", async () => {
    let online = true;
    const p = port({ home: async () => { if (!online) throw new StoreRequestError("offline"); return home([installed, notInstalled]); } });
    const client = createStoreClient(p);
    const signal = new AbortController().signal;
    expect((await client.home(signal)).offline).toBeUndefined();
    online = false;
    const cached = await client.home(signal);
    expect(cached).toMatchObject({ offline: true, stale: true, asOf: "2026-12-08T01:00:00.000Z" });
    await expect(createStoreClient(p).home(signal)).rejects.toMatchObject({ code: "offline" });
  });

  it("the offline banner says installed apps still work and offers Try again; installed apps keep Open", async () => {
    const onRetry = vi.fn();
    render(<StoreDiscover home={{ ...home([installed, notInstalled]), stale: true, offline: true }} onRetry={onRetry} inventory={undefined} iconUrl={() => ""} onSelect={() => undefined} onCategory={() => undefined} onGet={() => undefined} onOpen={() => undefined} />);
    // Figma 79.27 (live copy pass): "You’re offline · Cached from 10:40 · installs require connection."
    expect(screen.getByText(/^You’re offline · Cached from .+ · installs require connection\. Your apps work offline\.$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("button", { name: "Open Folio" }).length).toBeGreaterThan(0);
  });

  it("names every connected integration Made for you uses, Oxford-comma style (79.1 live copy)", () => {
    const service = (id: string, name: string) => ({ id, name, actions: ["read"] });
    const planner: StoreListingView = { ...notInstalled, id: "matrix:planner", slug: "planner", name: "Planner",
      worksWith: [service("gmail", "Gmail"), service("google_calendar", "Calendar"), service("github", "GitHub")] };
    const inventory = ["gmail", "google_calendar", "github"].map(id => ({ service: id, status: "active" as const }));
    render(<StoreDiscover home={{ ...home([]), forYouCandidates: [planner] }} inventory={inventory} iconUrl={() => ""} onSelect={() => undefined} onCategory={() => undefined} onGet={() => undefined} onOpen={() => undefined} />);
    expect(screen.getByText("Ready with Gmail, Calendar, and GitHub")).toBeTruthy();
  });

  it("opens on the view a launch asks for (⌘K My apps, Publish an app, Search the Store)", async () => {
    const { unmount } = render(<StoreView port={port()} initialView="my-apps" />);
    expect(await screen.findByRole("heading", { name: "My apps" })).toBeTruthy();
    unmount();
    render(<StoreView port={port()} initialView="search" />);
    await screen.findByRole("heading", { name: "Made by Matrix" });
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search the Matrix Store" }));
  });
});
