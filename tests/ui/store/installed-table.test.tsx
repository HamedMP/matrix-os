// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoreInstalledApp } from "../../../packages/contracts/src/store/index.js";
import { installedIntegrationSummary, sortInstalledApps } from "../../../packages/ui/src/store/installed-table-model.js";
import { InstalledTable } from "../../../packages/ui/src/store/InstalledTable.js";

afterEach(cleanup);

const base: StoreInstalledApp = { slug: "folio", listingId: "matrix:folio", name: "Folio", version: "1.4.0", creator: { kind: "matrix", name: "Matrix" }, icon: { type: "system", slug: "folio" }, worksWith: [], launchPath: "apps/folio", firstParty: true };
const gmail = { id: "gmail", name: "Gmail", optional: false, actions: [] };
const slack = { id: "slack", name: "Slack", optional: false, actions: [] };

describe("installedIntegrationSummary (79.11 Integrations column)", () => {
  it("names what is missing, says when nothing is needed, and stays neutral without an inventory", () => {
    expect(installedIntegrationSummary({ ...base, worksWith: [] }, [])).toEqual({ label: "None needed", tone: "neutral" });
    expect(installedIntegrationSummary({ ...base, worksWith: [slack] }, [{ service: "slack", status: "active" }])).toEqual({ label: "All connected", tone: "ok" });
    expect(installedIntegrationSummary({ ...base, worksWith: [gmail, slack] }, [{ service: "gmail", status: "active" }])).toEqual({ label: "Slack missing", tone: "warn" });
    expect(installedIntegrationSummary({ ...base, worksWith: [gmail, slack] }, [])).toEqual({ label: "Gmail and Slack missing", tone: "warn" });
    expect(installedIntegrationSummary({ ...base, worksWith: [gmail], integrationGrants: [{ id: "gmail", granted: false }] }, [{ service: "gmail", status: "active" }])).toEqual({ label: "Gmail not granted", tone: "warn" });
    expect(installedIntegrationSummary({ ...base, worksWith: [{ ...slack, optional: true }] }, [])).toEqual({ label: "Slack optional", tone: "neutral" });
    expect(installedIntegrationSummary({ ...base, worksWith: [gmail, slack] }, null)).toEqual({ label: "2 integrations", tone: "neutral" });
  });
});

describe("sortInstalledApps", () => {
  it("last opened puts the most recent first and never-opened or unknown apps last, by name", () => {
    const apps = [
      { ...base, slug: "c", name: "Charlie", lastOpenedAt: null },
      { ...base, slug: "a", name: "Alpha", lastOpenedAt: "2026-12-01T10:00:00.000Z" },
      { ...base, slug: "b", name: "Bravo", lastOpenedAt: "2026-12-09T10:00:00.000Z" },
      { ...base, slug: "d", name: "Delta" },
    ];
    expect(sortInstalledApps(apps, "last-opened").map(a => a.name)).toEqual(["Bravo", "Alpha", "Charlie", "Delta"]);
    expect(sortInstalledApps(apps, "name").map(a => a.name)).toEqual(["Alpha", "Bravo", "Charlie", "Delta"]);
  });
});

describe("InstalledTable (Figma 79.11)", () => {
  const props = (overrides: Partial<React.ComponentProps<typeof InstalledTable>> = {}): React.ComponentProps<typeof InstalledTable> => ({
    apps: [
      { ...base, worksWith: [slack], lastOpenedAt: new Date().toISOString(), sharedWith: [] },
      { ...base, slug: "notes", listingId: "matrix:notes", name: "Notes", launchPath: "apps/notes", sharedWith: [{ name: "Acme Studio" }] },
    ],
    computerName: "Main computer",
    port: { iconUrl: () => "", openApp: vi.fn() },
    inventory: [],
    confirmingSlug: null,
    removing: {},
    onConfirm: vi.fn(),
    onUninstall: vi.fn(),
    ...overrides,
  });

  it("is a table of App, Integrations, Shared and Last opened under Installed on <computer>", () => {
    render(<InstalledTable {...props()} />);
    expect(screen.getByRole("heading", { name: "Installed on Main computer" })).toBeTruthy();
    const table = screen.getByRole("table", { name: "Installed on Main computer" });
    expect(within(table).getAllByRole("columnheader").map(h => h.textContent)).toEqual(["App", "Integrations", "Shared", "Last opened", "Actions"]);
    const folio = within(table).getByRole("row", { name: /Folio/ });
    expect(within(folio).getByText("1.4.0 · Matrix")).toBeTruthy();
    expect(within(folio).getByText("Slack missing")).toBeTruthy();
    expect(within(folio).getByText("Only you")).toBeTruthy();
    expect(within(folio).getByText("Just now")).toBeTruthy();
    const notes = within(table).getByRole("row", { name: /Notes/ });
    expect(within(notes).getByText("Acme Studio")).toBeTruthy();
    // Unknown is never shown as a value: no sharing or last-opened data says nothing.
    expect(within(notes).getAllByText("—")).toHaveLength(1);
  });

  // Codex r7 P2-1. Fault: a computer that reports neither column showed dashes on every row and a
  // "Sort: last opened" that silently sorted by name.
  it("a computer that reports no sharing or last-opened data shows neither column nor the Last opened sort", () => {
    render(<InstalledTable {...props({ apps: [base, { ...base, slug: "notes", listingId: "matrix:notes", name: "Notes", launchPath: "apps/notes" }] })} />);
    const table = screen.getByRole("table", { name: "Installed on Main computer" });
    expect(within(table).getAllByRole("columnheader").map(h => h.textContent)).toEqual(["App", "Integrations", "Actions"]);
    expect(within(table).queryByText("—")).toBeNull();
    const trigger = screen.getByRole("button", { name: "Sort: name" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.getAllByRole("menuitem").map(i => i.textContent)).toEqual(["Name"]);
  });

  it("Sort switches between last opened and name", () => {
    render(<InstalledTable {...props()} />);
    const trigger = screen.getByRole("button", { name: "Sort: last opened" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Name" }));
    expect(screen.getByRole("button", { name: "Sort: name" })).toBeTruthy();
    expect(screen.getAllByRole("row").slice(1).map(r => within(r).getByRole("rowheader").textContent)).toEqual([expect.stringContaining("Folio"), expect.stringContaining("Notes")]);
  });

  it("the row menu offers what the host supports, opens the listing's integrations and asks before uninstalling", () => {
    const onConfirm = vi.fn();
    const onOpenListing = vi.fn();
    const showOnDesktop = vi.fn(async () => undefined);
    render(<InstalledTable {...props({ onConfirm, onOpenListing, port: { iconUrl: () => "", openApp: vi.fn(), showOnDesktop } })} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Folio" }), { key: "Enter" });
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map(i => i.textContent)).toEqual(["Open", "Show on Desktop", "Integrations and permissions", "Uninstall"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Show on Desktop" }));
    expect(showOnDesktop).toHaveBeenCalledWith("apps/folio");
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Folio" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Integrations and permissions" }));
    expect(onOpenListing).toHaveBeenCalledWith("matrix:folio");
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Folio" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Uninstall" }));
    expect(onConfirm).toHaveBeenCalledWith("folio");
  });

  it("without host support the menu has no Show on Desktop or listing entry", () => {
    render(<InstalledTable {...props()} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Folio" }), { key: "Enter" });
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map(i => i.textContent)).toEqual(["Open", "Uninstall"]);
  });
});
