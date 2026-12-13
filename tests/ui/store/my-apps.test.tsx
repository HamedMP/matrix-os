// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoreInstalledApp } from "../../../packages/contracts/src/store/index.js";
import { MyApps } from "../../../packages/ui/src/store/MyApps.js";
import { UpdatesPanel } from "../../../packages/ui/src/store/UpdatesPanel.js";
import { createStoreClient, StoreRequestError, type StorePort } from "../../../packages/ui/src/store/store-port.js";

afterEach(() => { cleanup(); vi.useRealTimers(); });

/** Figma 79.11: Uninstall lives in the row menu. */
async function chooseUninstall(name: string) {
  fireEvent.keyDown(await screen.findByRole("button", { name: `More for ${name}` }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Uninstall" }));
}

const folio: StoreInstalledApp = { slug: "folio", listingId: "matrix:folio", name: "Folio", version: "1.0.0", creator: { kind: "matrix", name: "Matrix" }, icon: { type: "system", slug: "folio" }, worksWith: [{ id: "gmail", name: "Gmail", optional: false, actions: [] }], launchPath: "apps/folio", firstParty: true };

function setup(options: { uninstallFails?: boolean; updates?: { slug: string; name: string; fromVersion: string; toVersion: string; edited: boolean; newAccess: string[] }[] } = {}) {
  let apps = [folio];
  let release: (() => void) | null = null;
  const calls: string[] = [];
  const port = {
    installed: async () => ({ items: apps, nextCursor: null, computer: { name: "Maya's Matrix" } }),
    uninstall: (slug: string) => new Promise((resolve, reject) => {
      calls.push(`uninstall:${slug}`);
      release = () => {
        if (options.uninstallFails) { reject(new StoreRequestError("conflict")); return; }
        apps = [];
        resolve({ slug, undo: { trashPath: ".trash/0b9b1c8e-2f7a-4a59-9e8e-3d1c7a5f6b21", entryId: "8d2a0f1e-4c3b-4e5d-9f6a-7b8c9d0e1f2a", expiresAt: "2026-12-08T02:00:05.000Z" } });
      };
    }),
    restore: async (slug: string) => { calls.push(`restore:${slug}`); apps = [folio]; return { slug, restored: true }; },
    iconUrl: () => "",
    openApp: vi.fn(),
    updates: async () => ({ items: options.updates ?? [] }),
    updateApp: async (slug: string, allow: boolean, _version?: string, newAccess?: string[]) => { calls.push(`update:${slug}:${allow}:${(newAccess ?? []).join("+")}`); if (!allow && options.updates?.find(u => u.slug === slug)?.newAccess.length) throw new StoreRequestError("approval_required"); return { version: "1.1.0" }; },
  } as unknown as StorePort;
  const client = createStoreClient(port);
  return { port, client, calls, release: () => act(async () => { release?.(); }) };
}

describe("My apps (79.11)", () => {
  it("lists the app on its computer and names a missing required integration (79.11)", async () => {
    const { client, port } = setup();
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByRole("heading", { name: "Installed on Maya's Matrix" })).toBeTruthy();
    expect(screen.getByText(/^1 app( ·|$)/)).toBeTruthy();
    expect(screen.getByText("Gmail missing")).toBeTruthy();
  });

  it("says access is not granted when a connected service has lost its grant", async () => {
    const { port } = setup();
    port.installed = async () => ({
      items: [{ ...folio, integrationGrants: [{ id: "gmail", granted: false }] }],
      nextCursor: null,
      computer: { name: "Maya's Matrix" },
    });
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[{ service: "gmail", status: "active" }]} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByText("Gmail not granted")).toBeTruthy();
    expect(screen.queryByText("All connected")).toBeNull();
  });

  it("keeps the row as Removing… until the server confirms, then offers Undo that restores it", async () => {
    const { client, port, calls, release } = setup();
    render(<MyApps client={client} port={port} inventory={[{ service: "gmail", status: "active" }]} onBrowse={() => undefined} onChanged={() => undefined} />);
    await chooseUninstall("Folio");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    expect(screen.getByText("Removing…")).toBeTruthy();
    expect(screen.getByText("Folio")).toBeTruthy();
    await release();
    const toast = await screen.findByText("Folio moved to Trash.");
    // Copy pass: "No apps yet" / "Apps you get show up here." / Browse (no computer handle, no explanation).
    await screen.findByText("No apps yet");
    expect(screen.getByText("Apps you get show up here.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Browse" })).toBeTruthy();
    fireEvent.click(within(toast.parentElement!).getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("1 app")).toBeTruthy();
    expect(calls).toEqual(["uninstall:folio", "restore:folio"]);
  });

  it("a failed uninstall keeps the app listed and shows only fixed copy", async () => {
    const { client, port, release } = setup({ uninstallFails: true });
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    await chooseUninstall("Folio");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await release();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Changed elsewhere. Review and try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Folio" })).toBeTruthy();
  });

  it("overlapping removals keep one Undo offer per app, and a finished restore leaves the newer offer (Greptile #4111)", async () => {
    const notes: StoreInstalledApp = { ...folio, slug: "notes", listingId: "matrix:notes", name: "Notes", launchPath: "apps/notes", worksWith: [] };
    let apps = [folio, notes];
    const pending: Record<string, () => void> = {};
    let finishRestore!: () => void;
    const entry = (n: number) => `8d2a0f1e-4c3b-4e5d-9f6a-7b8c9d0e1f2${n}`;
    const port = {
      installed: async () => ({ items: apps, nextCursor: null, computer: { name: "Maya's Matrix" } }),
      uninstall: (slug: string) => new Promise(resolve => {
        pending[slug] = () => { apps = apps.filter(a => a.slug !== slug); resolve({ slug, undo: { trashPath: `.trash/0b9b1c8e-2f7a-4a59-9e8e-3d1c7a5f6b2${slug === "folio" ? 1 : 2}`, entryId: entry(slug === "folio" ? 1 : 2), expiresAt: "2026-12-08T02:00:05.000Z" } }); };
      }),
      restore: (slug: string) => new Promise(resolve => { finishRestore = () => { apps = [...apps, slug === "folio" ? folio : notes]; resolve({ slug, restored: true }); }; }),
      iconUrl: () => "",
      openApp: vi.fn(),
      updates: async () => ({ items: [] }),
    } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    await chooseUninstall("Folio");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    // Another row stays usable while Folio is being removed.
    await chooseUninstall("Notes");
    expect(screen.getByText("Removing…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await act(async () => { pending.folio!(); });
    const folioToast = await screen.findByText("Folio moved to Trash.");
    fireEvent.click(within(folioToast.parentElement!).getByRole("button", { name: "Undo" }));
    await act(async () => { pending.notes!(); });
    expect(screen.getByText("Notes moved to Trash.")).toBeTruthy();
    await act(async () => { finishRestore(); });
    await screen.findByRole("button", { name: "Open Folio" });
    expect(screen.queryByText("Folio moved to Trash.")).toBeNull();
    const notesToast = screen.getByText("Notes moved to Trash.");
    expect(within(notesToast.parentElement!).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  // UI review ui-ws8-7784d4c61b P2: a failed restore must not stay on screen forever.
  it("a failed restore stays past the 5 s Undo window and can be dismissed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { port, release } = setup();
    const failing = { ...port, restore: async () => { throw new StoreRequestError("conflict"); } } as unknown as StorePort;
    render(<MyApps client={createStoreClient(failing)} port={failing} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    await chooseUninstall("Folio");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await release();
    fireEvent.click(within((await screen.findByText("Folio moved to Trash.")).parentElement!).getByRole("button", { name: "Undo" }));
    const failed = await screen.findByText("Couldn't restore Folio. It's in Trash.");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    expect(screen.getByText("Couldn't restore Folio. It's in Trash.")).toBeTruthy();
    fireEvent.click(within(failed.parentElement!).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Couldn't restore Folio. It's in Trash.")).toBeNull();
  });

  it("an undismissed failed restore clears itself after 10 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { port, release } = setup();
    const failing = { ...port, restore: async () => { throw new StoreRequestError("conflict"); } } as unknown as StorePort;
    render(<MyApps client={createStoreClient(failing)} port={failing} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    await chooseUninstall("Folio");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await release();
    fireEvent.click(within((await screen.findByText("Folio moved to Trash.")).parentElement!).getByRole("button", { name: "Undo" }));
    await screen.findByText("Couldn't restore Folio. It's in Trash.");
    await act(async () => { await vi.advanceTimersByTimeAsync(10_100); });
    expect(screen.queryByText("Couldn't restore Folio. It's in Trash.")).toBeNull();
  });

  it("the Undo offer disappears after 5 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { client, port, release } = setup();
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    await chooseUninstall("Folio");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await release();
    await screen.findByText("Folio moved to Trash.");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    expect(screen.queryByText("Folio moved to Trash.")).toBeNull();
  });

  it("keeps Undo available during an installed-list refresh without extending its deadline", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { client, port, release } = setup();
    const props = { client, port, inventory: [], onBrowse: () => undefined, onChanged: () => undefined };
    const { rerender } = render(<MyApps {...props} />);
    await chooseUninstall("Folio");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await release();
    await screen.findByRole("button", { name: "Undo" });

    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    let finishRefresh = () => { throw new Error("Installed list refresh did not start"); };
    port.installed = () => new Promise(resolve => {
      finishRefresh = () => resolve({ items: [], nextCursor: null, computer: { name: "Maya's Matrix" } });
    });
    await act(async () => { rerender(<MyApps {...props} refresh={1} />); });
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await act(async () => { finishRefresh(); });
  });

  it("shows Updates available only when there are updates; new access asks first; edited apps say Update manually", async () => {
    const { client, port, calls } = setup({ updates: [
      { slug: "folio", name: "Folio", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: ["gmail.send_email"] },
      { slug: "notes", name: "Notes", fromVersion: "1.0.0", toVersion: "2.0.0", edited: true, newAccess: [] },
    ] });
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByText("1 app · 2 updates")).toBeTruthy();
    expect(screen.getByText("Adds access to gmail: send email")).toBeTruthy();
    expect(screen.getByText("Edited on this computer · Update manually")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    fireEvent.click(await screen.findByRole("button", { name: "Allow and update" }));
    await screen.findByText("1 app · 2 updates");
    // Allow names exactly the access the owner was shown (Codex P0).
    expect(calls).toEqual(["update:folio:true:gmail.send_email"]);
  });

  it("Update all updates only the apps that need nothing new; ones adding access or edited here still ask (79.11)", async () => {
    const { client, port, calls } = setup({ updates: [
      { slug: "ship-log", name: "Ship Log", fromVersion: "1.3.0", toVersion: "1.4.0", edited: false, newAccess: [] },
      { slug: "team-wiki", name: "Team Wiki", fromVersion: "2.0.0", toVersion: "2.1.0", edited: false, newAccess: ["notion.read_databases"] },
      { slug: "notes", name: "Notes", fromVersion: "1.0.0", toVersion: "2.0.0", edited: true, newAccess: [] },
      { slug: "planner", name: "Planner", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] },
    ] });
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Update all (2)" }));
    await waitFor(() => expect(calls).toEqual(["update:ship-log:false:", "update:planner:false:"]));
    // Team Wiki still offers its own Update, which asks before new access.
    expect(screen.getAllByRole("button", { name: "Update" }).length).toBeGreaterThan(0);
  });

  it("Update all is not offered when no update can go without asking", async () => {
    const { client, port } = setup({ updates: [
      { slug: "team-wiki", name: "Team Wiki", fromVersion: "2.0.0", toVersion: "2.1.0", edited: false, newAccess: ["notion.read_databases"] },
    ] });
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    await screen.findByText("Adds access to notion: read databases");
    expect(screen.queryByRole("button", { name: /^Update all/ })).toBeNull();
  });

  it("shows the returned updates and tells the owner when there are more", async () => {
    const { port } = setup();
    const items = Array.from({ length: 50 }, (_, index) => ({
      slug: `app-${index}`, name: `App ${index}`, fromVersion: "1.0.0", toVersion: "2.0.0", edited: false, newAccess: [],
    }));
    port.updates = async () => ({ items, incomplete: true });
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);

    expect(await screen.findByText(/50 updates shown/)).toBeTruthy();
    expect(screen.getByText("More updates are available.")).toBeTruthy();
    expect(screen.getByText("App 49")).toBeTruthy();
  });

  it("no updates means no panel, not a zero badge", async () => {
    const { client, port } = setup();
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    await screen.findByText("1 app");
    expect(screen.queryByText("Updates available")).toBeNull();
  });

  it("a failed update check says so and retries, instead of looking like no updates (Greptile #4111)", async () => {
    let fail = true;
    const port = { installed: async () => ({ items: [folio], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(),
      updates: async () => { if (fail) throw new StoreRequestError("unavailable"); return { items: [{ slug: "folio", name: "Folio", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] }] }; } } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByText(/Couldn't check for updates/)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Updates available")).toBeTruthy();
  });

  it("apps the Store could not check are named as such next to the updates it did find, and can be checked again (Codex P1-11)", async () => {
    let unchecked: number | undefined = 3;
    const port = { installed: async () => ({ items: [folio], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(),
      updates: async () => ({ items: [{ slug: "folio", name: "Folio", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] }], ...(unchecked ? { unchecked } : {}) }) } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByText("Updates available")).toBeTruthy();
    const note = screen.getByText(/Couldn't check 3 apps for updates\./);
    expect(note.getAttribute("role")).toBe("status");
    unchecked = undefined;
    fireEvent.click(within(note).getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.queryByText(/Couldn't check/)).toBeNull());
    expect(screen.getByText("Updates available")).toBeTruthy();
  });

  it("an update this computer is too old for shows what it needs instead of Update; other updates still offer Update (Codex P1-7)", async () => {
    const calls: string[] = [];
    const port = { installed: async () => ({ items: [folio], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(),
      updates: async () => ({ items: [
        { slug: "garden", name: "Garden", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [], incompatible: { minVersion: "2026.12.2", currentVersion: "2026.12.1" } },
        { slug: "notes", name: "Notes", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] },
      ] }),
      updateApp: async (slug: string) => { calls.push(slug); return { version: "1.1.0" }; } } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    const garden = (await screen.findByText("Garden")).closest("li")!;
    expect(within(garden).getByRole("status").textContent).toBe("Needs Matrix 2026.12.2 or newer · this computer runs 2026.12.1. Update it from Settings → System.");
    expect(within(garden).queryByRole("button", { name: "Update" })).toBeNull();
    fireEvent.click(within(screen.getByText("Notes").closest("li")!).getByRole("button", { name: "Update" }));
    await waitFor(() => expect(calls).toEqual(["notes"]));
  });

  // Codex r5 (r4 P1-7 still open). Fault: a blocked update row that only describes where to update Matrix.
  it("a blocked update row offers this computer's system update where the host has one", async () => {
    const updateSystem = vi.fn();
    const updateApp = vi.fn();
    const port = { installed: async () => ({ items: [folio], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(), updateSystem, updateApp,
      updates: async () => ({ items: [
        { slug: "garden", name: "Garden", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [], incompatible: { minVersion: "2026.12.2", currentVersion: "2026.12.1" } },
      ] }) } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    const garden = (await screen.findByText("Garden")).closest("li")!;
    expect(within(garden).getByRole("status").textContent).toBe("Needs Matrix 2026.12.2 or newer · this computer runs 2026.12.1.");
    expect(within(garden).queryByRole("button", { name: "Update" })).toBeNull();
    fireEvent.click(within(garden).getByRole("button", { name: "Open system update" }));
    expect(updateSystem).toHaveBeenCalledOnce();
    expect(updateApp).not.toHaveBeenCalled();
  });

  it("when a newer release adds access mid-update, the page shows it before offering Allow (Greptile #4111)", async () => {
    let list = [{ slug: "folio", name: "Folio", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] as string[] }];
    const calls: string[] = [];
    const port = { installed: async () => ({ items: [folio], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(),
      updates: async () => ({ items: list }),
      updateApp: async (slug: string, allow: boolean, version?: string) => {
        calls.push(`${slug}:${allow}:${version}`);
        if (version !== "1.2.0") { list = [{ ...list[0]!, toVersion: "1.2.0", newAccess: ["gmail.send_email"] }]; throw new StoreRequestError("approval_required"); }
        return { version: "1.2.0" };
      } } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Update" }));
    expect(await screen.findByText("Adds access to gmail: send email")).toBeTruthy();
    expect(screen.getByText("v1.0.0 → v1.2.0")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Allow and update" }));
    await screen.findByText(/^1 app( ·|$)/);
    expect(calls).toEqual(["folio:false:1.1.0", "folio:true:1.2.0"]);
  });

  it("uninstalling refreshes updates, so a removed app never offers one (Greptile #4111)", async () => {
    let apps = [folio, { ...folio, slug: "notes", listingId: "matrix:notes", name: "Notes" }];
    const port = { installed: async () => ({ items: apps, nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(),
      updates: async () => ({ items: apps.filter(a => a.slug === "folio").map(a => ({ slug: a.slug, name: a.name, fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] })) }),
      uninstall: async (slug: string) => { apps = apps.filter(a => a.slug !== slug); return { slug, undo: { trashPath: ".trash/0b9b1c8e-2f7a-4a59-9e8e-3d1c7a5f6b21", entryId: "8d2a0f1e-4c3b-4e5d-9f6a-7b8c9d0e1f2a", expiresAt: "2026-12-08T02:00:05.000Z" } }; },
    } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByText("Updates available")).toBeTruthy();
    await chooseUninstall("Folio");
    fireEvent.click(await screen.findByRole("button", { name: "Move to Trash" }));
    await screen.findByText(/^1 app( ·|$)/);
    await waitFor(() => expect(screen.queryByText("Updates available")).toBeNull());
  });

  it("a refresh after an install elsewhere keeps an open Undo offer (Greptile #4111)", async () => {
    let apps = [folio, { ...folio, slug: "notes", listingId: "matrix:notes", name: "Notes" }];
    const port = { installed: async () => ({ items: apps, nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(), updates: async () => ({ items: [] }),
      uninstall: async (slug: string) => { apps = apps.filter(a => a.slug !== slug); return { slug, undo: { trashPath: ".trash/0b9b1c8e-2f7a-4a59-9e8e-3d1c7a5f6b21", entryId: "8d2a0f1e-4c3b-4e5d-9f6a-7b8c9d0e1f2a", expiresAt: "2026-12-08T02:00:05.000Z" } }; },
    } as unknown as StorePort;
    const client = createStoreClient(port);
    const view = render(<MyApps client={client} port={port} inventory={[]} refresh={0} onBrowse={() => undefined} onChanged={() => undefined} />);
    await chooseUninstall("Folio");
    fireEvent.click(await screen.findByRole("button", { name: "Move to Trash" }));
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
    view.rerender(<MyApps client={client} port={port} inventory={[]} refresh={1} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("an update adding more than 64 actions still parses, so other updates stay visible (Greptile #4111)", async () => {
    const newAccess = Array.from({ length: 100 }, (_, i) => `gmail.action_${i}`);
    const port = { updates: async () => ({ items: [{ slug: "folio", name: "Folio", fromVersion: "1.0.0", toVersion: "2.0.0", edited: false, newAccess }] }) } as unknown as StorePort;
    const { items } = await createStoreClient(port).updates(new AbortController().signal);
    expect(items[0]!.newAccess).toHaveLength(100);
  });

  it("a quarantined app says it was removed for safety, cannot be opened and can still be uninstalled (kill list)", async () => {
    const port = { installed: async () => ({ items: [{ ...folio, quarantined: true }], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(), updates: async () => ({ items: [] }) } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByText("Removed from the Matrix Store for safety · Your data is kept")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Folio" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Folio" }), { key: "Enter" });
    expect((await screen.findAllByRole("menuitem")).map(item => item.textContent)).toEqual(["Uninstall"]);
  });

  // Codex r10 P1-1 (UI half). Fault: My apps offered Open while the release's database commit was
  // undecided, so new code could run against the old tables before recovery rolled it back.
  it("an app whose install isn't settled says it is finishing and offers neither Open nor Uninstall yet", async () => {
    const port = { installed: async () => ({ items: [{ ...folio, pendingPublication: true }], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(), showOnDesktop: vi.fn(async () => undefined), updates: async () => ({ items: [] }) } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByText("Finishing the install · Opens once Maya's Matrix confirms it")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Folio" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More for Folio" })).toBeNull();
  });

  it("checks again while an install is finishing, and offers Open once it settles", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let pending = true;
      const installed = vi.fn(async () => ({ items: [{ ...folio, ...(pending ? { pendingPublication: true } : {}) }], nextCursor: null, computer: { name: "Maya's Matrix" } }));
      const port = { installed, iconUrl: () => "", openApp: vi.fn(), updates: async () => ({ items: [] }) } as unknown as StorePort;
      render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
      await screen.findByText(/Finishing the install/);
      pending = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(await screen.findByRole("button", { name: "Open Folio" })).toBeTruthy();
      const calls = installed.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      // Settled: no more checks.
      expect(installed.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  // Outcome: an update the computer has not settled yet says so, and the owner is not offered a
  // button that can only answer busy; the row turns back into Update once it settles.
  // Fault (Codex r10 P2-1 follow-up): a row marked `pending` showed a normal Update, counted in
  // Update all, and the list never looked again on its own.
  it("an update that is still finishing says so, stays out of Update all, and checks again until it settles", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let pending = true;
      const updates = vi.fn(async () => ({ items: [
        { slug: "garden", name: "Garden", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [], ...(pending ? { pending: true as const } : {}) },
        { slug: "planner", name: "Planner", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] },
      ] }));
      const port = { installed: async () => ({ items: [folio], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(), updates } as unknown as StorePort;
      render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
      const garden = (await screen.findByText("Garden")).closest("li")!;
      expect(within(garden).getByText("Finishing the last install or update")).toBeTruthy();
      expect(within(garden).queryByRole("button", { name: "Update" })).toBeNull();
      expect(screen.getByRole("button", { name: "Update all (1)" })).toBeTruthy();

      pending = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      await waitFor(() => expect(within(screen.getByText("Garden").closest("li")!).getByRole("button", { name: "Update" })).toBeTruthy());
      const calls = updates.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(updates.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  // Outcome: a computer that takes long to settle an install is not asked every 5 s for good; the
  // owner is told it is still finishing and can ask again.
  // Fault (t22n nit on e49fdb892a): the pending recheck polled every 5 s forever.
  it("checks less often while an install stays unsettled, then stops and offers Check again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const installed = vi.fn(async () => ({ items: [{ ...folio, pendingPublication: true as const }], nextCursor: null, computer: { name: "Maya's Matrix" } }));
      const port = { installed, iconUrl: () => "", openApp: vi.fn(), updates: async () => ({ items: [] }) } as unknown as StorePort;
      render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
      await screen.findByText(/Finishing the install/);
      const asked = () => installed.mock.calls.length;
      const first = asked();
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      await waitFor(() => expect(asked()).toBe(first + 1));
      // The next check waits longer than 5 s.
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(asked()).toBe(first + 1);
      // One act per step: React schedules each next check when the previous answer renders.
      for (let i = 0; i < 6; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      const stopped = asked();
      expect(stopped).toBe(first + 4);
      expect(screen.getByText("Still finishing. Check again later.")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
      expect(asked()).toBe(stopped);

      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await waitFor(() => expect(asked()).toBe(stopped + 1));
      expect(screen.queryByText("Still finishing. Check again later.")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // Outcome: when an update's outcome is unknown, My apps shows what the computer now says (here:
  // still finishing), not the old row with its Update button.
  // Fault (Codex r11 P2-3): a single Update that failed only showed an error; neither list was
  // read again, so the pending state and its checks never started.
  it("reads both lists again after a single update fails, so an unsettled update shows as finishing", async () => {
    let unsettled = false;
    const port = {
      installed: async () => ({ items: [{ ...folio, ...(unsettled ? { pendingPublication: true as const } : {}) }], nextCursor: null, computer: { name: "Maya's Matrix" } }),
      iconUrl: () => "", openApp: vi.fn(),
      updates: async () => ({ items: [{ slug: "folio", name: "Folio", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [], ...(unsettled ? { pending: true as const } : {}) }] }),
      updateApp: async () => { unsettled = true; throw new StoreRequestError("unavailable"); },
    } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    const row = (await screen.findByText("v1.0.0 → v1.1.0")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Update" }));
    expect(await screen.findByText("Finishing the last install or update")).toBeTruthy();
    expect(await screen.findByText("Finishing the install · Opens once Maya's Matrix confirms it")).toBeTruthy();
  });

  // Fault (Codex r12 P2-2): one failed refresh replaced the last good list, so nothing looked
  // unsettled any more and the later checks never ran.
  it("keeps checking an unsettled install after one refresh fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const answers: (() => Promise<unknown>)[] = [
        async () => ({ items: [{ ...folio, pendingPublication: true as const }], nextCursor: null, computer: { name: "Maya's Matrix" } }),
        async () => { throw new StoreRequestError("unavailable"); },
      ];
      const installed = vi.fn(() => (answers.shift() ?? (async () => ({ items: [folio], nextCursor: null, computer: { name: "Maya's Matrix" } })))());
      const port = { installed, iconUrl: () => "", openApp: vi.fn(), updates: async () => ({ items: [] }) } as unknown as StorePort;
      render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
      await screen.findByText(/Finishing the install/);
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(await screen.findByRole("button", { name: "Open Folio" })).toBeTruthy();
      expect(installed).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  // Fault (Codex r12 P3-1): an app that settled and then went unsettled again (a second update)
  // kept the used-up count of its first period and showed Check again at once.
  it("a second unsettled period for the same app starts its checks over", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let pending = true;
      const installed = vi.fn(async () => ({ items: [{ ...folio, ...(pending ? { pendingPublication: true as const } : {}) }], nextCursor: null, computer: { name: "Maya's Matrix" } }));
      const port = { installed, iconUrl: () => "", openApp: vi.fn(), updates: async () => ({ items: [] }) } as unknown as StorePort;
      const view = render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} refresh={0} onBrowse={() => undefined} onChanged={() => undefined} />);
      await screen.findByText(/Finishing the install/);
      for (let i = 0; i < 6; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(screen.getByText("Still finishing. Check again later.")).toBeTruthy();
      // Settled, seen through an ordinary reload (an install finishing elsewhere), not Check again.
      pending = false;
      view.rerender(<MyApps client={createStoreClient(port)} port={port} inventory={[]} refresh={1} onBrowse={() => undefined} onChanged={() => undefined} />);
      expect(await screen.findByRole("button", { name: "Open Folio" })).toBeTruthy();
      pending = true;
      view.rerender(<MyApps client={createStoreClient(port)} port={port} inventory={[]} refresh={2} onBrowse={() => undefined} onChanged={() => undefined} />);
      await screen.findByText(/Finishing the install/);
      expect(screen.queryByText("Still finishing. Check again later.")).toBeNull();
      const before = installed.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      await waitFor(() => expect(installed.mock.calls.length).toBe(before + 1));
    } finally {
      vi.useRealTimers();
    }
  });
});

// Codex r7 P1-2. Fault: an update the org had not approved only said so, with no way to ask for it,
// and a request for an older release left the live one blocked.
describe("an update the organization has not approved", () => {
  const block = { org: { id: "org_acme", name: "Acme Studio" }, listingId: "abc:garden", versionId: "abc:garden@1.1.0" };
  const updates = async () => ({ items: [{ slug: "garden", name: "Garden", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] }] });

  it("offers to ask the org for exactly that release, with a reason", async () => {
    const actions: unknown[] = [];
    const port = { installed: async () => ({ items: [folio], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(), updates,
      updateApp: async () => { throw new StoreRequestError("org_approval_required", block); },
      orgAction: async (org: string, action: unknown) => { actions.push([org, action]); return { id: "6a1b2c3d-1111-4222-8333-444455556666", created: true, versionId: block.versionId, version: "1.1.0", supersededRequestId: null }; } } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    const garden = (await screen.findByText("Garden")).closest("li")!;
    fireEvent.click(within(garden).getByRole("button", { name: "Update" }));
    const ask = await screen.findByRole("group", { name: "Ask Acme Studio to approve Garden 1.1.0" });
    fireEvent.change(within(ask).getByRole("textbox", { name: /Why you need it/ }), { target: { value: "Needs the new export" } });
    fireEvent.click(within(ask).getByRole("button", { name: "Ask Acme Studio" }));
    expect(await screen.findByText("Request sent. An admin at Acme Studio will see it, and you'll get a notification when they decide.")).toBeTruthy();
    expect(actions).toEqual([["org_acme", { type: "request", listingId: "abc:garden", versionId: "abc:garden@1.1.0", reason: "Needs the new export" }]]);
  });

  it("without the org's details it only says approval is needed", async () => {
    const port = { installed: async () => ({ items: [folio], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(), updates,
      updateApp: async () => { throw new StoreRequestError("org_approval_required"); } } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    fireEvent.click(within((await screen.findByText("Garden")).closest("li")!).getByRole("button", { name: "Update" }));
    expect((await screen.findByRole("alert")).textContent).toBe("This needs your organization's approval first.");
    expect(screen.queryByRole("group", { name: /Ask / })).toBeNull();
  });

  // Codex r8 P1-5. Fault: after asking, "Request sent" replaced Update for good, even once the org
  // approved or a newer release arrived.
  it("after asking, Check again retries the update, and a newer release replaces the old request", async () => {
    let refuse = true;
    const calls: string[] = [];
    const client = {
      updateApp: async (_slug: string, _allow: boolean, version?: string) => { calls.push(version ?? ""); if (refuse) throw new StoreRequestError("org_approval_required", block); return { version: version ?? "" }; },
      orgAction: async () => ({ id: "6a1b2c3d-1111-4222-8333-444455556666", created: true, versionId: block.versionId, version: "1.1.0", supersededRequestId: null }),
    } as unknown as Parameters<typeof UpdatesPanel>[0]["client"];
    const row = (toVersion: string) => [{ slug: "garden", name: "Garden", fromVersion: "1.0.0", toVersion, edited: false, newAccess: [] }];
    const onUpdated = vi.fn();
    const { rerender } = render(<UpdatesPanel client={client} updates={row("1.1.0")} onUpdated={onUpdated} onRefresh={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    const ask = await screen.findByRole("group", { name: "Ask Acme Studio to approve Garden 1.1.0" });
    fireEvent.click(within(ask).getByRole("button", { name: "Ask Acme Studio" }));
    await screen.findByText(/Request sent/);
    refuse = false;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalledOnce());
    expect(calls).toEqual(["1.1.0", "1.1.0"]);
    // Asked about 1.1.0; the list now offers 1.2.0: its own Update shows, not the old request.
    refuse = true;
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await screen.findByRole("group", { name: "Ask Acme Studio to approve Garden 1.1.0" });
    rerender(<UpdatesPanel client={client} updates={row("1.2.0")} onUpdated={onUpdated} onRefresh={() => undefined} />);
    expect(screen.queryByRole("group", { name: /Ask Acme Studio/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Update" })).toBeTruthy();
  });

  // Codex r9 (r8 P1-5 partial). Fault: once the org approved, a release that also adds personal access
  // answered approval_required, but the ask form stayed and hid Allow and update.
  it("after the org approves, Check again moves to the owner's own consent when the release adds access", async () => {
    let answer: "org" | "consent" = "org";
    const client = {
      updateApp: async () => { throw answer === "org" ? new StoreRequestError("org_approval_required", block) : new StoreRequestError("approval_required"); },
      orgAction: async () => ({ id: "6a1b2c3d-1111-4222-8333-444455556666", created: true, versionId: block.versionId, version: "1.1.0", supersededRequestId: null }),
    } as unknown as Parameters<typeof UpdatesPanel>[0]["client"];
    const stale = [{ slug: "garden", name: "Garden", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] }];
    const { rerender } = render(<UpdatesPanel client={client} updates={stale} onUpdated={() => undefined} onRefresh={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    const ask = await screen.findByRole("group", { name: "Ask Acme Studio to approve Garden 1.1.0" });
    fireEvent.click(within(ask).getByRole("button", { name: "Ask Acme Studio" }));
    await screen.findByText(/Request sent/);
    answer = "consent";
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: /Ask Acme Studio/ })).toBeNull());
    // The refreshed list names the access the server will ask for; Allow and update is offered for it.
    rerender(<UpdatesPanel client={client} updates={[{ ...stale[0]!, newAccess: ["gmail.read"] }]} onUpdated={() => undefined} onRefresh={() => undefined} />);
    expect(screen.getByRole("button", { name: "Allow and update" })).toBeTruthy();
  });

  // Fault (Codex r12 P2-3): after Check again on the org form, an update whose commit reply was
  // lost came back as a pending row, but the old form stayed on top and its button could send
  // another update.
  it("a pending row replaces the org form once the update is unsettled", async () => {
    let unsettled = false;
    let calls = 0;
    const port = { installed: async () => ({ items: [folio], nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(),
      updates: async () => ({ items: [{ slug: "garden", name: "Garden", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [], ...(unsettled ? { pending: true as const } : {}) }] }),
      updateApp: async () => {
        calls += 1;
        if (calls === 1) throw new StoreRequestError("org_approval_required", block);
        unsettled = true;
        throw new StoreRequestError("unavailable");
      } } as unknown as StorePort;
    render(<MyApps client={createStoreClient(port)} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    const garden = (await screen.findByText("Garden")).closest("li")!;
    fireEvent.click(within(garden).getByRole("button", { name: "Update" }));
    const ask = await screen.findByRole("group", { name: "Ask Acme Studio to approve Garden 1.1.0" });
    fireEvent.click(within(ask).getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Finishing the last install or update")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Ask Acme Studio to approve Garden 1.1.0" })).toBeNull();
  });
});
