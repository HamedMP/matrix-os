// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoreInstalledApp } from "../../../packages/contracts/src/store/index.js";
import { MyApps } from "../../../packages/ui/src/store/MyApps.js";
import { createStoreClient, StoreRequestError, type StorePort } from "../../../packages/ui/src/store/store-port.js";

afterEach(() => { cleanup(); vi.useRealTimers(); });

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
  it("lists the app with its computer, integration chips and a Limited badge when a required integration is missing", async () => {
    const { client, port } = setup();
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByText("1 app installed on Maya's Matrix")).toBeTruthy();
    expect(screen.getByLabelText("Gmail, needs connecting")).toBeTruthy();
    expect(screen.getByText("Limited")).toBeTruthy();
  });

  it("keeps the row as Removing… until the server confirms, then offers Undo that restores it", async () => {
    const { client, port, calls, release } = setup();
    render(<MyApps client={client} port={port} inventory={[{ service: "gmail", status: "active" }]} onBrowse={() => undefined} onChanged={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Uninstall Folio" }));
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
    expect(await screen.findByText("1 app installed on Maya's Matrix")).toBeTruthy();
    expect(calls).toEqual(["uninstall:folio", "restore:folio"]);
  });

  it("a failed uninstall keeps the app listed and shows only fixed copy", async () => {
    const { client, port, release } = setup({ uninstallFails: true });
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Uninstall Folio" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await release();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Changed elsewhere. Review and try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Folio" })).toBeTruthy();
  });

  // UI review ui-ws8-7784d4c61b P2: a failed restore must not stay on screen forever.
  async function failRestore() {
    const { port, release } = setup();
    const failing = { ...port, restore: async () => { throw new StoreRequestError("conflict"); } } as unknown as StorePort;
    render(<MyApps client={createStoreClient(failing)} port={failing} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Uninstall Folio" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await release();
    fireEvent.click(within((await screen.findByText("Folio moved to Trash.")).parentElement!).getByRole("button", { name: "Undo" }));
    return screen.findByText("Couldn't restore Folio. It's in Trash.");
  }

  it("a failed restore stays past the 5 s Undo window and can be dismissed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const failed = await failRestore();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    expect(screen.getByText("Couldn't restore Folio. It's in Trash.")).toBeTruthy();
    fireEvent.click(within(failed.parentElement!).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Couldn't restore Folio. It's in Trash.")).toBeNull();
  });

  it("an undismissed failed restore clears itself after 10 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await failRestore();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_100); });
    expect(screen.queryByText("Couldn't restore Folio. It's in Trash.")).toBeNull();
  });

  it("the Undo offer disappears after 5 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { client, port, release } = setup();
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Uninstall Folio" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await release();
    await screen.findByText("Folio moved to Trash.");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    expect(screen.queryByText("Folio moved to Trash.")).toBeNull();
  });

  it("shows Updates available only when there are updates; new access asks first; edited apps say Update manually", async () => {
    const { client, port, calls } = setup({ updates: [
      { slug: "folio", name: "Folio", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: ["gmail.send_email"] },
      { slug: "notes", name: "Notes", fromVersion: "1.0.0", toVersion: "2.0.0", edited: true, newAccess: [] },
    ] });
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByText("1 app installed on Maya's Matrix · 2 updates")).toBeTruthy();
    expect(screen.getByText("Adds access to gmail: send email")).toBeTruthy();
    expect(screen.getByText("Edited on this computer · Update manually")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    fireEvent.click(await screen.findByRole("button", { name: "Allow and update" }));
    await screen.findByText("1 app installed on Maya's Matrix · 2 updates");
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

  it("no updates means no panel, not a zero badge", async () => {
    const { client, port } = setup();
    render(<MyApps client={client} port={port} inventory={[]} onBrowse={() => undefined} onChanged={() => undefined} />);
    await screen.findByText("1 app installed on Maya's Matrix");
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
    await screen.findByText(/1 app installed/);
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
    fireEvent.click(screen.getByRole("button", { name: "Uninstall Folio" }));
    fireEvent.click(await screen.findByRole("button", { name: "Move to Trash" }));
    await screen.findByText(/1 app installed/);
    await waitFor(() => expect(screen.queryByText("Updates available")).toBeNull());
  });

  it("a refresh after an install elsewhere keeps an open Undo offer (Greptile #4111)", async () => {
    let apps = [folio, { ...folio, slug: "notes", listingId: "matrix:notes", name: "Notes" }];
    const port = { installed: async () => ({ items: apps, nextCursor: null, computer: { name: "Maya's Matrix" } }), iconUrl: () => "", openApp: vi.fn(), updates: async () => ({ items: [] }),
      uninstall: async (slug: string) => { apps = apps.filter(a => a.slug !== slug); return { slug, undo: { trashPath: ".trash/0b9b1c8e-2f7a-4a59-9e8e-3d1c7a5f6b21", entryId: "8d2a0f1e-4c3b-4e5d-9f6a-7b8c9d0e1f2a", expiresAt: "2026-12-08T02:00:05.000Z" } }; },
    } as unknown as StorePort;
    const client = createStoreClient(port);
    const view = render(<MyApps client={client} port={port} inventory={[]} refresh={0} onBrowse={() => undefined} onChanged={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Uninstall Folio" }));
    fireEvent.click(await screen.findByRole("button", { name: "Move to Trash" }));
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
    view.rerender(<MyApps client={client} port={port} inventory={[]} refresh={1} onBrowse={() => undefined} onChanged={() => undefined} />);
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
  });
});
