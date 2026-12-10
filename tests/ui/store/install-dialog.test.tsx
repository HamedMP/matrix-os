// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Hono } from "hono";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { InstallDialog } from "../../../packages/ui/src/store/InstallDialog.js";
import type { GalleryAppListing } from "../../../packages/contracts/src/app-gallery.js";
import type { StoreConnectFailure } from "../../../packages/contracts/src/store/index.js";
import type { AppGalleryService } from "../../../packages/gateway/src/app-gallery/service.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { registerStoreRoutes } from "../../../packages/gateway/src/store/routes.js";
import { createStorePlatformClient, type StorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { StoreView } from "../../../packages/ui/src/store/StoreView.js";
import { createStoreClient, storeRequestErrorFromBody, type StorePort } from "../../../packages/ui/src/store/store-port.js";

let homePath = "";
beforeEach(async () => {
  homePath = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-dialog-"));
});
beforeAll(() => {
  // jsdom has no modal dialogs; the shared Dialog drives the native element.
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(async () => {
  cleanup();
  await rm(homePath, { recursive: true, force: true });
});

const base = { collection: "personal" as const, category: "Finance", description: "A ledger for receipts", tagline: "Your spending", accent: "forest" as const, view: "finance" as const, entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" as const }], importGoal: "Extract receipts", highlights: ["Currency totals"] };
const apps = [
  { ...base, id: "folio", name: "Folio", icon: "folio", services: [{ id: "gmail", name: "Gmail", actions: ["list_messages"] }, { id: "slack", name: "Slack", actions: ["post_message"], optional: true }] },
  { ...base, id: "notes", name: "Notes", icon: "notes", services: [] },
];

function setup(options: { connectResult?: "connected" | StoreConnectFailure; failInstall?: boolean; slowInventory?: boolean; gate?: Promise<void>; startGate?: Promise<void>; connectGate?: Promise<void>; platform?: StorePlatformClient } = {}) {
  const starts: { skipped: string[] }[] = [];
  const installed = new Set<string>();
  const connections: { service: string; status: string }[] = [];
  const gallery: AppGalleryService = {
    async list(): Promise<GalleryAppListing[]> { return apps.map(a => ({ ...a, installed: installed.has(a.id), ...(installed.has(a.id) ? { launchPath: `apps/${a.id}`, installedName: a.name } : {}) })); },
    async install(id) {
      if (options.failInstall) throw new Error("disk full at /home/matrix");
      if (options.gate) await options.gate;
      const dir = join(homePath, "apps", id);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "matrix.json"), JSON.stringify({
        slug: id, name: apps.find(app => app.id === id)!.name, icon: `gallery-${id}`, listingTrust: "first_party",
        runtime: "static", runtimeVersion: "^1.0.0", version: "1.0.0",
      }));
      installed.add(id);
      return { status: "installed", slug: id, name: id, path: `apps/${id}` };
    },
  };
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  // The owner database's app registry: a Made by Matrix app's tables are created before it is installed.
  registerStoreRoutes(app, { homePath, ownerIds: ["owner"], env: { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv, platform: options.platform ?? null, gallery, appRegistry: { register: async () => undefined }, computer: { name: "Maya's Matrix", version: "2026.12.1" } });
  const call =async (path: string, init?: RequestInit) => {
    const res = await app.request(path, init);
    const body = await res.json();
    if (!res.ok) throw storeRequestErrorFromBody(res.status, body);
    return body;
  };
  const post = (path: string, body: unknown) => call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const opened: string[] = [];
  const port: StorePort = {
    flags: () => call("/api/store/flags"),
    home: () => call("/api/store/catalog/home"),
    catalog: q => call(`/api/store/catalog?${new URLSearchParams(q as Record<string, string>)}`),
    listing: id => call(`/api/store/listings/${encodeURIComponent(id)}`),
    search: q => call(`/api/store/search?${new URLSearchParams({ ...q, worksWith: q.worksWith?.join(",") ?? "" } as Record<string, string>)}`.replace(/&worksWith=(?=&|$)/, "")),
    reviews: id => call(`/api/store/listings/${encodeURIComponent(id)}/reviews`),
    setRating: async () => ({ average: 5, count: 1 }),
    installed: () => call("/api/store/installed"),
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
    buildWithMatrix: () => undefined,
    connections: async () => connections,
    iconUrl: () => "",
    openApp: path => { opened.push(path); },
    installPlan: listingId => post("/api/store/installs/plan", { listingId }),
    installStart: async body => { starts.push(body as { skipped: string[] }); const started = await post("/api/store/installs", body); if (options.startGate) await options.startGate; return started; },
    installJob: id => call(`/api/store/installs/${id}`),
    connect: async service => {
      const result = options.connectResult ?? "connected";
      // connectGate: the sign-in window stays open until the test finishes it.
      if (options.connectGate) await options.connectGate;
      // slowInventory: the sign-in succeeded but the inventory has not caught up yet.
      if (result === "connected" && !options.slowInventory) connections.push({ service, status: "active" });
      return result;
    },
  };
  return { port, opened, installed, starts };
}

async function openGet(name: string) {
  fireEvent.click((await screen.findAllByRole("button", { name: `Get ${name}` }))[0]!);
  return screen.findByRole("dialog", { name: `Install ${name}` });
}

describe("Store install dialog (79.5-79.8)", () => {
  // Codex r5 P0-2. Fault: an org policy that could not be read offering Install as if no org governed it.
  it("offers a retry, never Install, while the org's approval rules cannot be read", async () => {
    let down = true;
    const platform = createStorePlatformClient({
      url: "http://platform.test", machine: { token: "t", handle: "maya" },
      fetchImpl: async url => {
        const path = new URL(String(url)).pathname;
        // PostHog has installs and publishing on for this owner (the platform's answer).
        if (path.endsWith("/store/switches")) return Response.json({ install: true, publish: true });
        if (path.endsWith("/store/orgs")) return down ? new Response("", { status: 503 }) : Response.json({ items: [] });
        return Response.json({ items: [], nextCursor: null, asOf: "2026-12-08T00:00:00.000Z", stale: false });
      },
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { port, starts } = setup({ platform });
    render(<StoreView port={port} />);
    const dialog = await openGet("Notes");
    expect((await within(dialog).findByRole("alert")).textContent).toContain("Couldn't check whether this app needs approval. Nothing was installed.");
    expect(within(dialog).queryByRole("button", { name: /install/i })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Continue" })).toBeNull();
    down = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Check again" }));
    await within(dialog).findByRole("heading", { name: "Allow Notes to…" });
    expect(within(dialog).getByRole("button", { name: "Allow and install" })).toBeTruthy();
    expect(starts).toEqual([]);
    vi.restoreAllMocks();
  });

  it("installs with one inline connection: Integrations → Permissions → Install → Open", async () => {
    const { port, opened, installed } = setup();
    render(<StoreView port={port} />);
    const dialog = await openGet("Folio");
    // Live Figma 79.5–79.8 copy.
    await within(dialog).findByText("0 of 2 integrations connected.");
    expect(within(dialog).getByText(/Revoke any time in Settings › Integrations\./)).toBeTruthy();
    const connect = within(dialog).getByRole("button", { name: "Connect Gmail" });
    expect(connect.textContent).toBe("Connect");
    fireEvent.click(connect);
    await within(dialog).findByLabelText("Gmail, connected");
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(within(dialog).getByRole("heading", { name: "Allow Folio to…" })).toBeTruthy();
    expect(within(dialog).getByText("Review before it installs")).toBeTruthy();
    expect(within(dialog).getByText("List messages")).toBeTruthy();
    // Back returns to the integrations step.
    fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
    await within(dialog).findByText("1 of 2 integrations connected.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
    await within(dialog).findByRole("heading", { name: "Folio is installed" }, { timeout: 4000 });
    expect(within(dialog).getByText("On Maya's Matrix · version 1.0.0")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
    expect(installed.has("folio")).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Open Folio" }));
    expect(opened).toEqual(["apps/folio"]);
  });

  it("Done closes the installed dialog without opening the app (79.8)", async () => {
    const { port, opened } = setup();
    render(<StoreView port={port} />);
    const dialog = await openGet("Folio");
    await within(dialog).findByText("0 of 2 integrations connected.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Install without Gmail and Slack" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Allow and install" }));
    await within(dialog).findByRole("heading", { name: "Folio is installed" }, { timeout: 4000 });
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Install Folio" })).toBeNull());
    expect(opened).toEqual([]);
  });

  // Figma 79.9 / R-IN-12, Codex r7 P1-6. Fault: "is on your Desktop" claimed on every host (Canvas,
  // Web Mobile, hosts that place nothing) with no way to undo it.
  it("without a host placement the announcement says installed, not on your Desktop, and has no Undo (79.9)", async () => {
    const { port } = setup();
    render(<StoreView port={port} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Allow and install" }));
    const toast = await screen.findByRole("status", { name: "Folio is installed" }, { timeout: 4000 });
    expect(within(toast).getByText("Installed from the Matrix Store")).toBeTruthy();
    expect(within(toast).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByText(/is on your Desktop/)).toBeNull();
  });

  it("names where the host placed the app, and Undo removes only that placement (79.9)", async () => {
    const { port } = setup();
    const removed: string[] = [];
    const placed: string[] = [];
    render(<StoreView port={{ ...port, placeInstalledApp: async (path: string) => { placed.push(path); return "desktop" as const; }, removeInstalledPlacement: async (path: string, placement: string) => { removed.push(`${placement}:${path}`); } }} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Allow and install" }));
    const toast = await screen.findByRole("status", { name: "Folio is on your Desktop" }, { timeout: 4000 });
    expect(placed).toEqual(["apps/folio"]);
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    // UI review (8f11780da9): the remover is told which placement to undo (Canvas is not the Desktop).
    await waitFor(() => expect(removed).toEqual(["desktop:apps/folio"]));
    await waitFor(() => expect(screen.queryByRole("status", { name: "Folio is on your Desktop" })).toBeNull());
  });

  it("an app placed on the Canvas says so, and Undo removes the Canvas placement (79.9)", async () => {
    const { port } = setup();
    const removed: string[] = [];
    render(<StoreView port={{ ...port, placeInstalledApp: async () => "canvas" as const, removeInstalledPlacement: async (path: string, placement: string) => { removed.push(`${placement}:${path}`); } }} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Allow and install" }));
    const toast = await screen.findByRole("status", { name: "Folio is on your Canvas" }, { timeout: 4000 });
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(removed).toEqual(["canvas:apps/folio"]));
  });

  it("keeps a failed placement Undo actionable and lets the user retry (79.9)", async () => {
    const { port } = setup();
    const removeInstalledPlacement = vi.fn<NonNullable<StorePort["removeInstalledPlacement"]>>()
      .mockRejectedValueOnce(new Error("internal host failure"))
      .mockResolvedValueOnce(undefined);
    render(<StoreView port={{ ...port, placeInstalledApp: async () => "desktop", removeInstalledPlacement }} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Allow and install" }));
    const toast = await screen.findByRole("status", { name: "Folio is on your Desktop" }, { timeout: 4000 });
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    expect((await within(toast).findByRole("alert")).textContent).toBe("Couldn't remove the app icon. Try again.");
    expect(within(toast).getByRole("button", { name: "Dismiss" })).toBeTruthy();
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.queryByRole("status", { name: "Folio is on your Desktop" })).toBeNull());
    expect(removeInstalledPlacement).toHaveBeenCalledTimes(2);
  });

  it("keeps a newer announcement when an earlier placement Undo completes (79.9)", async () => {
    const { port } = setup();
    const firstUndo = Promise.withResolvers<void>();
    const removeInstalledPlacement = vi.fn(() => firstUndo.promise);
    render(<StoreView port={{ ...port, placeInstalledApp: async () => "desktop", removeInstalledPlacement }} />);
    const firstDialog = await openGet("Folio");
    fireEvent.click(await within(firstDialog).findByRole("button", { name: "Install without Gmail and Slack" }));
    fireEvent.click(await within(firstDialog).findByRole("button", { name: "Allow and install" }));
    const firstToast = await screen.findByRole("status", { name: "Folio is on your Desktop" }, { timeout: 4000 });
    fireEvent.click(await within(firstDialog).findByRole("button", { name: "Done" }));
    fireEvent.click(within(firstToast).getByRole("button", { name: "Undo" }));
    expect(removeInstalledPlacement).toHaveBeenCalledWith("apps/folio", "desktop");

    fireEvent.click(await screen.findByRole("button", { name: "Money" }));
    const nextDialog = await openGet("Notes");
    fireEvent.click(await within(nextDialog).findByRole("button", { name: "Allow and install" }));
    await screen.findByRole("status", { name: "Notes is on your Desktop" }, { timeout: 4000 });
    await act(async () => { firstUndo.resolve(); await firstUndo.promise; });
    expect(screen.getByRole("status", { name: "Notes is on your Desktop" })).toBeTruthy();
  });

  it("a placement the host could not make is not claimed (79.9)", async () => {
    const { port } = setup();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<StoreView port={{ ...port, placeInstalledApp: async () => { throw new Error("placement failed"); }, removeInstalledPlacement: async () => undefined }} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Allow and install" }));
    const toast = await screen.findByRole("status", { name: "Folio is installed" }, { timeout: 4000 });
    expect(within(toast).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("skipping a required integration still installs, in limited mode (R-IN-4)", async () => {
    const { port } = setup();
    render(<StoreView port={port} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" }));
    expect(within(dialog).getByText(/Gmail isn't connected/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
    await within(dialog).findByText(/^Installed without Gmail, so Folio stays limited\./, {}, { timeout: 4000 });
  });

  // Codex r6 P1-1. Fault: after Install without, Back and a successful connect still sent the
  // service as skipped, while Integrations showed it connected.
  it("Back lets the owner revise an Install without: a service connected afterwards is installed with access", async () => {
    const { port, starts } = setup();
    render(<StoreView port={port} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" }));
    expect(within(dialog).getByText("Gmail isn't connected, so Folio is installed without it.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Connect Gmail" }));
    await within(dialog).findByLabelText("Gmail, connected");
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(within(dialog).queryByText("Gmail isn't connected, so Folio is installed without it.")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
    await within(dialog).findByRole("heading", { name: "Folio is installed" }, { timeout: 4000 });
    expect(starts.at(-1)!.skipped).toEqual(["slack"]);
  });

  // Codex r4 P1-2. Fault: promising that connecting a skipped integration later lifts the limit.
  // Connecting only links the account; the installed app's access does not change.
  it("never promises that connecting a skipped integration later restores the app, and says how to add access", async () => {
    const restore = "To add access later, connect Gmail and Slack, then uninstall the app in My apps and install it again. Its data is kept.";
    const { port } = setup();
    render(<StoreView port={port} />);
    const dialog = await openGet("Folio");
    await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" });
    expect(within(dialog).getByText(`Without Gmail and Slack, the app is installed with limited access. ${restore}`)).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/until you connect/i);
    fireEvent.click(within(dialog).getByRole("button", { name: "Install without Gmail and Slack" }));
    expect(within(dialog).getByText("Gmail isn't connected, so Folio is installed without it.")).toBeTruthy();
    expect(within(dialog).getByText(`Connecting later doesn't give Folio access. ${restore}`)).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/until you connect/i);
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
    await within(dialog).findByRole("heading", { name: /Folio is installed/ }, { timeout: 4000 });
    // Only the required service limits the app; the optional one is not named.
    expect(within(dialog).getByText("Installed without Gmail, so Folio stays limited. To add access later, connect Gmail, then uninstall the app in My apps and install it again. Its data is kept.")).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/until you connect/i);
  });

  // Codex r4 P1-1. Fault: a sign-in that finishes after the owner chose to install without the
  // service takes it off the skipped list, so the app is granted what the owner declined.
  it("installs without a service the owner skipped, even when its sign-in finishes afterwards", async () => {
    let finishSignIn!: () => void;
    const { port, starts } = setup({ connectGate: new Promise<void>(r => { finishSignIn = r; }) });
    let signedIn = false;
    const tracked: StorePort = { ...port, connect: async (service, signal) => { const result = await port.connect(service, signal); signedIn = true; return result; } };
    render(<StoreView port={tracked} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Connect Gmail" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Install without Gmail and Slack" }));
    expect(within(dialog).getByText(/Gmail isn't connected/)).toBeTruthy();
    finishSignIn();
    await waitFor(() => expect(signedIn).toBe(true));
    // Any late completion handler and inventory refresh has run by now.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(within(dialog).getByText(/Gmail isn't connected/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
    await within(dialog).findByRole("heading", { name: /Folio is installed/ }, { timeout: 4000 });
    expect(starts[0]!.skipped).toEqual(["gmail", "slack"]);
  });

  // Fault: the inventory changing for any other reason (another window, a refresh) between the
  // owner's skip and Allow, so the request differs from the selection the owner reviewed.
  it("submits the reviewed selection when the inventory later shows a skipped service connected", async () => {
    const { port, starts } = setup();
    const client = createStoreClient(port);
    const listing = (await client.catalog({} as never, new AbortController().signal)).items.find(item => item.name === "Folio")!;
    const props = { listing, client, port, refreshInventory: vi.fn(), onInstalled: vi.fn(), onOpen: vi.fn(), onClose: vi.fn() };
    const view = render(<InstallDialog {...props} inventory={[]} />);
    const dialog = await screen.findByRole("dialog", { name: "Install Folio" });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" }));
    view.rerender(<InstallDialog {...props} inventory={[{ service: "gmail", status: "active" }]} />);
    expect(within(dialog).getByText(/Gmail isn't connected/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
    await within(dialog).findByRole("heading", { name: /Folio is installed/ }, { timeout: 4000 });
    expect(starts[0]!.skipped).toEqual(["gmail", "slack"]);
    expect(props.refreshInventory).not.toHaveBeenCalled();
  });

  it("an app with no integrations skips step 1 and says it uses only its own tables", async () => {
    const { port } = setup();
    render(<StoreView port={port} />);
    fireEvent.click(await screen.findByRole("button", { name: "Money" }));
    const dialog = await openGet("Notes");
    await within(dialog).findByText("This app uses only its own tables.");
    expect(within(dialog).queryByText(/It works with/)).toBeNull();
    expect(within(dialog).getAllByRole("listitem").map(li => li.textContent)).toEqual(["1Permissions", "2Install"]);
  });

  it("a failed sign-in shows only the allowlisted reason and offers Try again (79.29)", async () => {
    const { port } = setup({ connectResult: "admin_approval" });
    render(<StoreView port={port} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Connect Gmail" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe("Gmail didn't connect. Your workspace needs an admin to approve Matrix.");
    expect(within(dialog).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("a failed install says nothing was changed and never shows the server's error text (79.28)", async () => {
    const { port } = setup({ failInstall: true });
    render(<StoreView port={port} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
    await within(dialog).findByRole("heading", { name: "Folio didn't install · Nothing was changed on Maya's Matrix" }, { timeout: 4000 });
    expect(dialog.textContent).not.toContain("disk full");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Try again" })).toBeTruthy());
  });

  it("an install refused because the name is taken says why, and changes nothing (Codex P0)", async () => {
    // What an uninstalled app from another listing leaves behind under the same slug.
    const records = join(homePath, "data/store-installs");
    await mkdir(records, { recursive: true });
    await writeFile(join(records, "folio.json"), JSON.stringify({ listingId: "abc123:folio", versionId: "11111111-2222-4333-8444-555555555555", version: "1.0.0", capabilities: [], files: {} }));
    try {
      const { port } = setup();
      render(<StoreView port={port} />);
      const dialog = await openGet("Folio");
      fireEvent.click(await within(dialog).findByRole("button", { name: "Install without Gmail and Slack" }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
      await within(dialog).findByRole("heading", { name: "Folio didn't install · Nothing was changed on Maya's Matrix. Another app on this computer already uses this name, or still has data saved under it." }, { timeout: 4000 });
    } finally { await rm(join(records, "folio.json"), { force: true }); }
  });

  it("a service connected in the dialog is never sent as skipped while the inventory catches up (Greptile #4111)", async () => {
    const { port, starts } = setup({ slowInventory: true });
    render(<StoreView port={port} />);
    const dialog = await openGet("Folio");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Connect Gmail" }));
    await within(dialog).findByLabelText("Gmail, connected");
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
    await within(dialog).findByRole("heading", { name: /Folio is installed/ }, { timeout: 4000 });
    expect(starts[0]!.skipped).toEqual(["slack"]);
  });

  it("waits for the connection inventory before Continue can send services as skipped (Greptile #4111)", async () => {
    const { port } = setup();
    let release!: () => void;
    const pending = new Promise<void>(r => { release = r; });
    const slow: StorePort = { ...port, connections: async signal => { await pending; return port.connections(signal); } };
    render(<StoreView port={slow} />);
    const dialog = await openGet("Folio");
    await within(dialog).findByText("Checking which integrations are connected…");
    expect(within(dialog).getByRole("button", { name: "Continue" }).hasAttribute("disabled")).toBe(true);
    expect(within(dialog).queryByRole("button", { name: /^Install without/ })).toBeNull();
    release();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Continue" }).hasAttribute("disabled")).toBe(false));
  });

  it("a failed connection inventory offers Try again, and never installs a connected service as skipped (Greptile #4111)", async () => {
    const { port, starts } = setup();
    await port.connect("gmail", new AbortController().signal);
    let failing = true;
    const flaky: StorePort = { ...port, connections: async signal => { if (failing) throw new Error("platform down"); return port.connections(signal); } };
    render(<StoreView port={flaky} />);
    const dialog = await openGet("Folio");
    await within(dialog).findByText("Couldn't check which integrations are connected.");
    expect(within(dialog).getByRole("button", { name: "Continue" }).hasAttribute("disabled")).toBe(true);
    failing = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Check again" }));
    await within(dialog).findByLabelText("Gmail, connected");
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
    await within(dialog).findByRole("heading", { name: /Folio is installed/ }, { timeout: 4000 });
    expect(starts[0]!.skipped).toEqual(["slack"]);
  });

  it("a failed connection inventory installs without its services only after an explicit choice (Greptile #4111)", async () => {
    const { port, starts } = setup();
    const down: StorePort = { ...port, connections: async () => { throw new Error("platform down"); } };
    render(<StoreView port={down} />);
    const dialog = await openGet("Folio");
    await within(dialog).findByText("Couldn't check which integrations are connected.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Install without Gmail and Slack" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Allow and install" }));
    await within(dialog).findByRole("heading", { name: /Folio is installed/ }, { timeout: 4000 });
    expect(starts[0]!.skipped).toEqual(["gmail", "slack"]);
  });

  it("an install hidden before it finishes still turns Get into Open (Greptile #4111)", async () => {
    let release!: () => void;
    const { port } = setup({ gate: new Promise<void>(r => { release = r; }) });
    render(<StoreView port={port} />);
    const dialog = await openGet("Notes");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Allow and install" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Hide" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Install Notes" })).toBeNull());
    release();
    expect((await screen.findAllByRole("button", { name: "Open Notes" }, { timeout: 5000 })).length).toBeGreaterThan(0);
  }, 10_000);

  it("an install that finishes while My apps is open shows up there (Greptile #4111)", async () => {
    let release!: () => void;
    const { port } = setup({ gate: new Promise<void>(r => { release = r; }) });
    let installedLoads = 0;
    const counting: StorePort = { ...port, installed: signal => { installedLoads += 1; return port.installed(signal); } };
    render(<StoreView port={counting} />);
    const dialog = await openGet("Notes");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Allow and install" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Hide" }));
    fireEvent.click(await screen.findByRole("button", { name: "My apps" }));
    await screen.findByRole("heading", { name: "My apps" });
    await waitFor(() => expect(installedLoads).toBe(1));
    release();
    await waitFor(() => expect(installedLoads).toBe(2), { timeout: 5000 });
    expect(await screen.findByRole("button", { name: "Open Notes" })).toBeTruthy();
  }, 10_000);

  it("closing the dialog while the start request is pending still turns Get into Open (Greptile #4111)", async () => {
    let releaseStart!: () => void;
    let releaseInstall!: () => void;
    const { port } = setup({ startGate: new Promise<void>(r => { releaseStart = r; }), gate: new Promise<void>(r => { releaseInstall = r; }) });
    render(<StoreView port={port} />);
    const dialog = await openGet("Notes");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Allow and install" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Install Notes" })).toBeNull());
    releaseStart();
    releaseInstall();
    expect((await screen.findAllByRole("button", { name: "Open Notes" }, { timeout: 5000 })).length).toBeGreaterThan(0);
  }, 10_000);
});
