// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import catalogJson from "../../home/system/app-gallery.json" with { type: "json" };
import { AppGalleryCatalogSchema, type GalleryAppListing } from "../../packages/contracts/src/app-gallery.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { registerStoreRoutes } from "../../packages/gateway/src/store/routes.js";
import { WebMobileStoreHost } from "../../shell/src/components/store/WebMobileStoreHost";

/** The selected home computer: another computer than the one serving this page. */
const SELECTED = "https://app.matrix.test/vm/studio-mac";
const gallery = AppGalleryCatalogSchema.parse(catalogJson);

let homePath: string;
let requested: string[];
beforeEach(async () => {
  homePath = await mkdtemp(join(tmpdir(), "matrix-store-mobile-"));
  await mkdir(join(homePath, "apps/folio"), { recursive: true });
  await writeFile(join(homePath, "apps/folio/matrix.json"), JSON.stringify({ icon: "gallery-folio", listingTrust: "first_party" }));
  // The real gateway Store routes answer only on the selected computer's base URL.
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  registerStoreRoutes(app, {
    homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "studio_v2,studio_v2_store" } as NodeJS.ProcessEnv, platform: null,
    gallery: { async list(): Promise<GalleryAppListing[]> { return gallery.apps.map(a => ({ ...a, installed: a.id === "folio", ...(a.id === "folio" ? { launchPath: "apps/folio" } : {}) })); }, async install() { throw new Error("unused"); } },
  });
  app.get("/api/integrations", c => c.json([]));
  requested = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requested.push(url);
    if (!url.startsWith(`${SELECTED}/`)) return new Response("{}", { status: 404 });
    return app.request(url.slice(SELECTED.length), init);
  });
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await rm(homePath, { recursive: true, force: true });
});

describe("Web Mobile full-screen Store (M9, D32 host for WS-17)", () => {
  it("browses the selected computer's Store, never the page's own gateway", async () => {
    render(<WebMobileStoreHost baseUrl={SELECTED} onBack={() => undefined} onOpenApp={() => undefined} onBuildWithMatrix={() => undefined} />);
    expect(await screen.findByRole("heading", { name: "Categories" })).toBeTruthy();
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every(url => url.startsWith(`${SELECTED}/api/`))).toBe(true);
    // App icons come from the selected computer too.
    await waitFor(() => expect(document.querySelector(`img[src^="${SELECTED}/icons/"]`)).toBeTruthy());
  });

  it("Back returns to More, and Open launches the installed app on the selected computer", async () => {
    const onBack = vi.fn();
    const onOpenApp = vi.fn();
    render(<WebMobileStoreHost baseUrl={`${SELECTED}/`} onBack={onBack} onOpenApp={onOpenApp} onBuildWithMatrix={() => undefined} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Open Folio" }))[0]!);
    expect(onOpenApp).toHaveBeenCalledWith("apps/folio", "Folio");
    fireEvent.click(screen.getByRole("button", { name: "Back to More" }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(requested.every(url => url.startsWith(`${SELECTED}/api/`) && !url.includes("studio-mac//"))).toBe(true);
  });

  it("a parent re-render with new callbacks neither reloads the Store nor calls a stale callback", async () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender } = render(<WebMobileStoreHost baseUrl={SELECTED} onBack={() => undefined} onOpenApp={first} onBuildWithMatrix={() => undefined} />);
    await screen.findAllByRole("button", { name: "Open Folio" });
    const homeLoads = () => requested.filter(url => url.endsWith("/api/store/catalog/home")).length;
    const before = homeLoads();
    rerender(<WebMobileStoreHost baseUrl={SELECTED} onBack={() => undefined} onOpenApp={latest} onBuildWithMatrix={() => undefined} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Open Folio" })[0]!);
    expect(latest).toHaveBeenCalledWith("apps/folio", "Folio");
    expect(first).not.toHaveBeenCalled();
    expect(homeLoads()).toBe(before);
  });

  // Codex r6 P1-2. Fault: switching the selected computer kept computer A's Store state (Open) while
  // requests and callbacks went to computer B.
  it("switching to another computer starts the Store over on that computer", async () => {
    const other = "https://app.matrix.test/vm/other-box";
    const { rerender } = render(<WebMobileStoreHost baseUrl={SELECTED} onBack={() => undefined} onOpenApp={() => undefined} onBuildWithMatrix={() => undefined} />);
    await screen.findAllByRole("button", { name: "Open Folio" });
    requested = [];
    rerender(<WebMobileStoreHost baseUrl={other} onBack={() => undefined} onOpenApp={() => undefined} onBuildWithMatrix={() => undefined} />);
    // The other computer doesn't answer in this fixture: nothing from the first computer may remain.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Open Folio" })).toBeNull());
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every(url => url.startsWith(`${other}/`))).toBe(true);
  });

  it("refuses a base URL that isn't http(s), without requesting anything", async () => {
    render(<WebMobileStoreHost baseUrl="javascript:alert(1)" onBack={() => undefined} onOpenApp={() => undefined} onBuildWithMatrix={() => undefined} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(requested).toEqual([]);
  });
});
