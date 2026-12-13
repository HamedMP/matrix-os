// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import catalogJson from "../../../home/system/app-gallery.json" with { type: "json" };
import { AppGalleryCatalogSchema, type GalleryAppListing } from "../../../packages/contracts/src/app-gallery.js";
import type { StoreCatalogPage, StoreInstallStart } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { StoreView } from "../../../packages/ui/src/store/StoreView.js";
import { StoreRequestError, storeRequestErrorFromBody, type StorePort } from "../../../packages/ui/src/store/store-port.js";

let homePath: string;
beforeEach(async () => {
  homePath = await mkdtemp(join(tmpdir(), "matrix-store-discover-"));
  await mkdir(join(homePath, "apps/folio"), { recursive: true });
  await writeFile(join(homePath, "apps/folio/matrix.json"), JSON.stringify({ icon: "gallery-folio", listingTrust: "first_party" }));
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await rm(homePath, { recursive: true, force: true });
});

const gallery = AppGalleryCatalogSchema.parse(catalogJson);

/** The real gateway Store routes behind a port, so the UI is tested against the producer. */
function gatewayPort(options: { connections?: unknown; connectionsStatus?: number; platform?: "down" | "up" | null; delayHomeMs?: number } = {}) {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  const platform = options.platform == null ? null : createStorePlatformClient({
    url: "http://platform.test",
    // `options.platform` is read per request, so a test can bring the platform back up.
    fetchImpl: async url => {
      if (options.platform === "down") return new Response("", { status: 503 });
      const page = { items: [], nextCursor: null, asOf: "2026-12-08T00:00:00.000Z", stale: false } satisfies StoreCatalogPage;
      const target = new URL(String(url));
      return Response.json(target.pathname.endsWith("/search") ? { ...page, match: target.searchParams.get("match") === "any" ? "any" : "all" } : page);
    },
  });
  registerStoreRoutes(app, {
    homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "studio_v2,studio_v2_store" } as NodeJS.ProcessEnv, platform,
    gallery: { async list(): Promise<GalleryAppListing[]> { return gallery.apps.map(a => ({ ...a, installed: a.id === "folio", ...(a.id === "folio" ? { launchPath: "apps/folio" } : {}) })); }, async install() { throw new Error("unused"); } },
  });
  const get = async (path: string) => {
    const res = await app.request(path);
    const body = await res.json();
    if (!res.ok) throw storeRequestErrorFromBody(res.status, body);
    return body;
  };
  const opened: string[] = [];
  const built: string[] = [];
  const port: StorePort = {
    flags: () => get("/api/store/flags"),
    home: async () => { if (options.delayHomeMs) await new Promise(r => setTimeout(r, options.delayHomeMs)); return get("/api/store/catalog/home"); },
    catalog: q => get(`/api/store/catalog?${new URLSearchParams(q as Record<string, string>)}`),
    listing: id => get(`/api/store/listings/${encodeURIComponent(id)}`),
    search: q => get(`/api/store/search?${new URLSearchParams(Object.fromEntries(Object.entries({ ...q, worksWith: q.worksWith?.join(",") }).filter(([, v]) => v)) as Record<string, string>)}`),
    reviews: id => get(`/api/store/listings/${encodeURIComponent(id)}/reviews`),
    setRating: async () => ({ average: 5, count: 1 }),
    installed: () => get("/api/store/installed"),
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
    uninstall: async () => { throw new Error("unused"); },
    restore: async () => { throw new Error("unused"); },
    buildWithMatrix: prompt => { built.push(prompt); },
    connections: async () => {
      if (options.connectionsStatus) throw storeRequestErrorFromBody(options.connectionsStatus, {});
      return options.connections ?? [];
    },
    iconUrl: icon => icon.type === "system" ? `/icons/${icon.slug}.png` : "",
    openApp: path => { opened.push(path); },
  };
  return { port, opened, built };
}

// UI review (8f11780da9). Fault: session replay recorded member names, request reasons and Shared-with
// names shown in the Store.
describe("Store privacy in session replay", () => {
  it("the Store root is masked from replay", async () => {
    const { port } = gatewayPort();
    const { container } = render(<StoreView port={port} />);
    expect(container.querySelector(".matrix-store")?.classList.contains("ph-no-capture")).toBe(true);
  });
});

describe("StoreView Discover (79.1)", () => {
  it("opens the publishing app picker from the Store header", async () => {
    const { port } = gatewayPort();
    render(<StoreView port={port} />);
    fireEvent.click(screen.getByRole("button", { name: "Publish an app" }));
    expect(await screen.findByRole("heading", { name: /Pick the app/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Publishing" }).getAttribute("aria-current")).toBe("page");
  });

  it("shows Made for you only with apps ready for the connected integrations", async () => {
    const { port } = gatewayPort({ connections: [{ service: "gmail", status: "active" }] });
    render(<StoreView port={port} />);
    const section = await screen.findByRole("heading", { name: "Made for you" });
    expect(screen.getByText("Ready with Gmail")).toBeTruthy();
    const tiles = section.closest("section")!.querySelectorAll(".mxst-tile");
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThanOrEqual(4);
  });

  // Codex r9 (r8 P1-6 partial). Fault: opening a Made for you tile's details and pressing Get there
  // reported the install as Other.
  it("an install started from a Made for you tile's details still says Made for you", async () => {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
    const { port } = gatewayPort({ connections: [{ service: "gmail", status: "active" }] });
    const starts: StoreInstallStart[] = [];
    const listings = new Map<string, { name: string; slug: string }>();
    Object.assign(port, {
      installPlan: async (listingId: string) => {
        const target = listings.get(listingId)!;
        return { planId: "44444444-4444-4444-8444-444444444444", planRevision: 1, listingId, slug: target.slug, name: target.name, version: "1.0.0",
          computer: { name: "Maya's Matrix", version: "2026.12.1" }, integrations: [], permissions: [], firstParty: true, alreadyInstalled: false,
          org: null, incompatible: null, expiresAt: "2099-12-09T00:00:00.000Z" };
      },
      installStart: async (body: StoreInstallStart) => { starts.push(body); throw new StoreRequestError("unavailable"); },
    });
    const listing = port.listing;
    port.listing = async id => { const view = await listing(id) as { name: string; slug: string }; listings.set(id, view); return view; };
    render(<StoreView port={port} />);
    const section = (await screen.findByRole("heading", { name: "Made for you" })).closest("section")!;
    // A tile for an app this computer doesn't have yet.
    const tile = [...section.querySelectorAll<HTMLElement>(".mxst-tile")].find(t => within(t).queryByRole("button", { name: /^Get / }))!;
    const name = within(tile).getByRole("button", { name: /^Get / }).getAttribute("aria-label")!;
    fireEvent.click(tile.querySelector<HTMLButtonElement>(".mxst-tile__art")!);
    await screen.findByRole("button", { name: "Back to Discover" });
    const get = await screen.findByRole("button", { name });
    fireEvent.click(get);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: /install/i }));
    await waitFor(() => expect(starts).toHaveLength(1));
    expect(starts[0]!.source).toBe("made_for_you");
  });

  it("hides Made for you, instead of showing it empty, when the integration inventory can't be read", async () => {
    const { port } = gatewayPort({ connectionsStatus: 503 });
    render(<StoreView port={port} />);
    await screen.findByRole("heading", { name: "Made by Matrix" });
    expect(screen.queryByRole("heading", { name: "Made for you" })).toBeNull();
    // The hero's Works with chips say "unknown", never "needs connecting", without an inventory.
    expect(screen.queryByLabelText(/needs connecting/)).toBeNull();
  });

  it("a failed home section shows its own inline error while the other sections render", async () => {
    const { port } = gatewayPort({ platform: "down" });
    render(<StoreView port={port} />);
    const top = await screen.findByRole("region", { name: "Top apps" });
    expect(top.textContent).toContain("This section will be back soon.");
    const matrix = screen.getByRole("region", { name: "Made by Matrix" });
    expect(matrix.querySelectorAll("li").length).toBe(4);
  });

  it("never flashes the skeleton before 150 ms", async () => {
    vi.useFakeTimers();
    const { port } = gatewayPort({ delayHomeMs: 400 });
    render(<StoreView port={port} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(140); });
    expect(screen.queryByLabelText("Loading the Matrix Store")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(30); });
    expect(screen.getByLabelText("Loading the Matrix Store")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    vi.useRealTimers();
    await screen.findByRole("heading", { name: "Made by Matrix" });
  });

  it("an installed app offers Open, which launches it; categories open a category page", async () => {
    const { port, opened } = gatewayPort();
    render(<StoreView port={port} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Open Folio" }))[0]!);
    expect(opened).toEqual(["apps/folio"]);
    fireEvent.click(screen.getByRole("button", { name: "Money" }));
    await screen.findByRole("heading", { name: "Money" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Folio details" })).toBeTruthy());
  });

  it("All categories opens every app across categories (79.1)", async () => {
    const { port } = gatewayPort();
    render(<StoreView port={port} />);
    fireEvent.click(await screen.findByRole("button", { name: "All categories" }));
    await screen.findByRole("heading", { name: "All apps" });
    // Apps from more than one category, e.g. Folio (Money) and a Work starter.
    await waitFor(() => expect(screen.getAllByRole("button", { name: / details$/ }).length).toBeGreaterThan(4));
    expect(screen.getByRole("button", { name: "Folio details" })).toBeTruthy();
  });

  it("See all opens the whole home section, beyond the four rows Discover shows (79.1)", async () => {
    const { port } = gatewayPort();
    render(<StoreView port={port} />);
    const column = (await screen.findByRole("region", { name: "Made by Matrix" }));
    expect(column.querySelectorAll(".mxst-rows > li").length).toBe(4);
    fireEvent.click(within(column).getByRole("button", { name: "See all Made by Matrix" }));
    const page = await screen.findByRole("region", { name: "Made by Matrix" });
    expect(page.querySelectorAll(".mxst-rows > li").length).toBeGreaterThan(4);
    fireEvent.click(screen.getByRole("button", { name: "← Back" }));
    await screen.findByRole("heading", { name: "Categories" });
  });

  it("the detail page's back link names the page it returns to (79.4 '← Money')", async () => {
    const { port } = gatewayPort();
    render(<StoreView port={port} />);
    fireEvent.click(await screen.findByRole("button", { name: "Money" }));
    fireEvent.click(await screen.findByRole("button", { name: "Folio details" }));
    await screen.findByRole("heading", { name: "Folio" });
    expect(screen.queryByRole("search")).toBeNull();
    const back = screen.getByRole("button", { name: "Back to Money" });
    expect(back.textContent).toBe("Money");
    fireEvent.click(back);
    await screen.findByRole("heading", { name: "Money" });
  });

  it("the detail page hides 'N of M connected' when the inventory is unknown", async () => {
    const { port } = gatewayPort({ connectionsStatus: 503 });
    render(<StoreView port={port} />);
    fireEvent.click(await screen.findByRole("button", { name: "Money" }));
    fireEvent.click(await screen.findByRole("button", { name: "Folio details" }));
    const heading = await screen.findByRole("heading", { name: /^Works with/ });
    expect(heading.textContent).toBe("Works with");
  });

  it("the detail page never promises that connecting later lifts the limit (Codex r4 P1-2)", async () => {
    const { port } = gatewayPort({ connections: [] });
    render(<StoreView port={port} />);
    fireEvent.click(await screen.findByRole("button", { name: "Money" }));
    fireEvent.click(await screen.findByRole("button", { name: "Folio details" }));
    await screen.findByRole("heading", { name: /^Works with/ });
    expect(screen.queryByText(/until you connect it/)).toBeNull();
    expect(screen.getByText("Missing one? You can still install it with limited access. To add access later, connect it, then uninstall the app in My apps and install it again. Its data is kept.")).toBeTruthy();
  });
});

/** Opens a shared (Radix) Select by keyboard and picks an option: jsdom has no pointer capture. */
async function choose(trigger: HTMLElement, option: string | RegExp) {
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

describe("StoreView Discover filter chips (79.1)", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView ??= () => undefined;
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => undefined;
  });

  it("Category opens that category's page", async () => {
    const { port } = gatewayPort();
    render(<StoreView port={port} />);
    await choose(await screen.findByRole("combobox", { name: "Category" }), "Money");
    await screen.findByRole("heading", { name: "Money" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Folio details" })).toBeTruthy());
  });

  // Codex r6 P1-3. Fault: the chip searched for the service *label* as text, so a listing naming the
  // integration differently ("Drive" for google_drive) was left out, and Close matches ran on the label.
  it("Works with lists the connected integrations and filters by the chosen one, without typing its name", async () => {
    const { port } = gatewayPort({ connections: [{ service: "gmail", status: "active" }] });
    const searches: Parameters<StorePort["search"]>[0][] = [];
    const search = port.search;
    render(<StoreView port={{ ...port, search: (q, signal) => { searches.push(q); return search(q, signal); } }} />);
    // The chip names integrations the way the Store's listings do, so it fills in once Home has loaded.
    await screen.findByRole("heading", { name: "Made by Matrix" });
    await choose(await screen.findByRole("combobox", { name: "Works with" }), "Gmail");
    expect(await screen.findByRole("button", { name: "Works with Gmail", pressed: true })).toBeTruthy();
    expect((screen.getByRole("searchbox", { name: "Search the Matrix Store" }) as HTMLInputElement).value).toBe("");
    expect(await screen.findByRole("heading", { name: /^\d+\+? apps? that work with Gmail/ })).toBeTruthy();
    expect(searches.length).toBeGreaterThan(0);
    expect(searches.every(q => q.q === "" && q.worksWith?.join() === "gmail" && q.match !== "any")).toBe(true);
    // Figma 79.2: with results and a filter on, the filter bar offers Clear filters.
    await screen.findByRole("list", { name: "Results" });
    expect(within(screen.getByRole("group", { name: "Filters" })).getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });

  // "Org only" is not offered until an org catalog filter exists (Codex r6 P1-4).
  it("Works with is unavailable until an integration is connected, and there is no Org only chip", async () => {
    const { port } = gatewayPort({ connections: [] });
    render(<StoreView port={port} />);
    expect((await screen.findByRole("combobox", { name: "Works with" })).hasAttribute("disabled") || (await screen.findByRole("combobox", { name: "Works with" })).getAttribute("data-disabled") !== null).toBe(true);
    expect(screen.queryByRole("button", { name: "Org only" })).toBeNull();
  });
});
describe("StoreView search (79.2, 79.26)", () => {
  it("'/' focuses search; results say how many apps matched and in which fields", async () => {
    const { port } = gatewayPort({ connections: [{ service: "stripe", status: "active" }] });
    render(<StoreView port={port} />);
    await screen.findByRole("heading", { name: "Made by Matrix" });
    const box = screen.getByRole("searchbox", { name: "Search the Matrix Store" });
    fireEvent.keyDown(screen.getByRole("heading", { name: "Matrix Store" }), { key: "/" });
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: "stripe" } });
    const heading = await screen.findByRole("heading", { name: /apps? for “stripe” · sorted by best match/ });
    expect(heading).toBeTruthy();
    expect(screen.getAllByText(/Matched in .*works with/).length).toBeGreaterThan(0);
    // Figma 79.2: each result is a card with its integration chips.
    const results = screen.getByRole("list", { name: "Results" });
    expect(within(results).getAllByLabelText(/^Stripe(,|$)/).length).toBeGreaterThan(0);
  });

  it("no exact match says so and lists Close matches, and nothing at all offers Build it with Matrix with the gallery prompt (79.26)", async () => {
    const { port, built } = gatewayPort();
    render(<StoreView port={port} />);
    await screen.findByRole("heading", { name: "Made by Matrix" });
    const box = screen.getByRole("searchbox", { name: "Search the Matrix Store" });
    fireEvent.change(box, { target: { value: "stripe chess" } });
    await screen.findByRole("heading", { name: "No apps for “stripe chess”" });
    expect(within(screen.getByRole("region", { name: "Close matches" })).getAllByRole("button", { name: /details$/ }).length).toBeGreaterThan(0);
    // Figma 79.26 (live frame 3195:181033, owner decision over Codex r8/r9 P2-4): the empty state with
    // Build it sits above the close matches, and building is not offered a second time below them.
    expect(within(screen.getByRole("status")).getByRole("button", { name: "Build it with Matrix" })).toBeTruthy();
    expect(screen.queryByText(/Not quite it\?/)).toBeNull();
    fireEvent.change(box, { target: { value: "qqqzzz" } });
    await screen.findByRole("heading", { name: "No apps for “qqqzzz”" });
    // Figma 79.26 copy; Clear filters only appears when a filter is on.
    expect(screen.getByText("Try fewer words, clear filters, or build it.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    // Figma 79.26: Build it carries the sparkle icon.
    expect(screen.getByRole("button", { name: "Build it with Matrix" }).querySelector("svg")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Build it with Matrix" }));
    expect(built).toHaveLength(1);
    expect(built[0]).toContain("[BUILD] Build an app for my Matrix computer: qqqzzz.");
    // Nothing shared a word with the query, so there are no close matches to show.
    expect(screen.queryByRole("region", { name: "Close matches" })).toBeNull();
  });

  it("an empty search with a filter on offers Clear filters, which turns the filter off (79.26)", async () => {
    const { port } = gatewayPort({ connections: [{ service: "gmail", status: "active" }] });
    render(<StoreView port={port} />);
    await screen.findByRole("heading", { name: "Made by Matrix" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the Matrix Store" }), { target: { value: "qqqzzz" } });
    fireEvent.click(await screen.findByRole("button", { name: "Works with Gmail", pressed: false }));
    await screen.findByRole("button", { name: "Works with Gmail", pressed: true });
    fireEvent.click(await screen.findByRole("button", { name: "Clear filters" }));
    expect(await screen.findByRole("button", { name: "Works with Gmail", pressed: false })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  // Codex r8 P2-5. Fault: filters changed on the results page were lost on Back from a listing.
  it("filters changed on the results page are still on after Back from a listing", async () => {
    const { port } = gatewayPort({ connections: [{ service: "gmail", status: "active" }] });
    render(<StoreView port={port} />);
    await screen.findByRole("heading", { name: "Made by Matrix" });
    await choose(await screen.findByRole("combobox", { name: "Works with" }), "Gmail");
    const results = await screen.findByRole("list", { name: "Results" });
    fireEvent.click(screen.getByRole("button", { name: "Ready to use first" }));
    expect(screen.getByRole("button", { name: "Ready to use first" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(results).getAllByRole("button", { name: /details$/ })[0]!);
    fireEvent.click(await screen.findByRole("button", { name: /Back/ }));
    expect((await screen.findByRole("button", { name: "Ready to use first" })).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Works with Gmail", pressed: true })).toBeTruthy();
  });

  // Fault: turning off the only filter of a filter-only search asked the Store for nothing at all.
  it("turning off the only filter of a Works with search goes back to Discover", async () => {
    const { port } = gatewayPort({ connections: [{ service: "gmail", status: "active" }] });
    render(<StoreView port={port} />);
    await screen.findByRole("heading", { name: "Made by Matrix" });
    await choose(await screen.findByRole("combobox", { name: "Works with" }), "Gmail");
    fireEvent.click(await screen.findByRole("button", { name: "Works with Gmail", pressed: true }));
    expect(await screen.findByRole("heading", { name: "Made by Matrix" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Codex r4 P1-13. Fault: a platform outage shown as "No app does this yet" with a pitch to build one.
  it("a search the Store could not finish asks to try again instead of saying no app does this", async () => {
    const options: Parameters<typeof gatewayPort>[0] = { platform: "down" };
    const { port } = gatewayPort(options);
    render(<StoreView port={port} />);
    await screen.findByRole("heading", { name: "Made by Matrix" });
    const box = screen.getByRole("searchbox", { name: "Search the Matrix Store" });
    fireEvent.change(box, { target: { value: "qqqzzz" } });
    await screen.findByRole("heading", { name: "Couldn't finish searching for “qqqzzz”" });
    expect(screen.queryByText(/No app does this yet/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Build it with Matrix" })).toBeNull();
    options.platform = "up";
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { name: "No apps for “qqqzzz”" });
    expect(screen.getByRole("button", { name: "Build it with Matrix" })).toBeTruthy();
  });

  it("keeps the matches it has when the Store does not answer, says the search is incomplete, and offers to try again", async () => {
    const options: Parameters<typeof gatewayPort>[0] = { platform: "down" };
    const { port } = gatewayPort(options);
    render(<StoreView port={port} />);
    await screen.findByRole("heading", { name: "Made by Matrix" });
    const box = screen.getByRole("searchbox", { name: "Search the Matrix Store" });
    fireEvent.change(box, { target: { value: "stripe" } });
    await screen.findByRole("heading", { name: /apps? found so far for “stripe”/ });
    expect(screen.getByRole("button", { name: "Revenue details" })).toBeTruthy();
    expect(screen.getByText("The Matrix Store didn't answer, so this search is incomplete.")).toBeTruthy();
    // Close matches from an unfinished search are not presented as "no exact matches".
    fireEvent.change(box, { target: { value: "stripe chess" } });
    await screen.findByRole("heading", { name: /apps? found so far for “stripe chess”/ });
    expect(screen.queryByRole("region", { name: "Close matches" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Build it with Matrix" })).toBeNull();
    options.platform = "up";
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("region", { name: "Close matches" });
  });

});
