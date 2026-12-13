// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AppWindow } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recentAppsPaneList } from "../../../packages/ui/src/store/apps-pane-recent.js";
import { appsPaneOrigin } from "../../../packages/ui/src/store/apps-pane-origin.js";
import { AppsSidebarPane, type AppsPaneApp, type AppsPaneSource } from "../../../packages/ui/src/store/AppsSidebarPane.js";
import { registerStoreAppsPane } from "../../../packages/ui/src/store/apps-pane-registration.js";
import { createActions, sidebarPanes } from "../../../packages/ui/src/studio/registry/registries.js";
import { STORE_STUDIO_FLAG } from "../../../packages/ui/src/store/studio-registrations.js";

afterEach(cleanup);

const apps: AppsPaneApp[] = [
  { id: "launch-checklist", name: "Launch checklist", iconUrl: "", path: "apps/launch-checklist", detail: "v1.2" },
  { id: "interview-notes", name: "Interview notes", iconUrl: "", path: "apps/interview-notes", detail: "Draft" },
  { id: "todo", name: "Todo", iconUrl: "", path: "apps/todo" },
];

function source(overrides: Partial<AppsPaneSource> = {}): AppsPaneSource {
  return { useApps: () => ({ status: "ready", items: apps }), useStoreOpen: () => false, openApp: vi.fn(), newApp: vi.fn(), ...overrides };
}

describe("Apps sidebar pane (Figma 79.1 left column)", () => {
  it("shows Search apps, New app, Matrix Store and the computer's apps under Mine", () => {
    const src = source();
    const onOpenStore = vi.fn();
    render(<AppsSidebarPane source={src} onOpenStore={onOpenStore} />);
    expect(screen.getByRole("searchbox", { name: "Search apps" })).toBeTruthy();
    fireEvent.click(screen.getByRole("treeitem", { name: "New app" }));
    expect(src.newApp).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("treeitem", { name: "Matrix Store" }));
    expect(onOpenStore).toHaveBeenCalledOnce();
    const mine = screen.getByRole("group", { name: "Mine" });
    expect(within(mine).getAllByRole("treeitem").map(row => row.getAttribute("aria-label"))).toEqual(["Launch checklist", "Interview notes", "Todo"]);
    expect(within(mine).getByText("Draft")).toBeTruthy();
    fireEvent.keyDown(within(mine).getByRole("treeitem", { name: "Todo" }), { key: "Enter" });
    expect(src.openApp).toHaveBeenCalledWith(apps[2]);
  });

  // UI review (8f11780da9): the pane lists the owner's apps by name, so replay masks it.
  it("is masked from session replay", () => {
    const { container } = render(<AppsSidebarPane source={source()} onOpenStore={() => undefined} />);
    expect(container.querySelector(".mxst-apps-pane")?.classList.contains("ph-no-capture")).toBe(true);
  });

  // Codex r7 P2-4. Fault: a tree whose arrow keys did nothing, with every row a tab stop.
  it("is one tab stop, and arrow keys, Home and End move through its rows", () => {
    render(<AppsSidebarPane source={source()} onOpenStore={() => undefined} />);
    const rows = screen.getAllByRole("treeitem");
    expect(rows.map(row => row.getAttribute("aria-label"))).toEqual(["New app", "Matrix Store", "Launch checklist", "Interview notes", "Todo"]);
    expect(rows.filter(row => row.tabIndex === 0)).toEqual([rows[0]]);
    rows[0]!.focus();
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: "Matrix Store" }));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: "Todo" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: "Interview notes" }));
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: "New app" }));
    expect(screen.getAllByRole("treeitem").filter(row => row.tabIndex === 0)).toEqual([screen.getByRole("treeitem", { name: "New app" })]);
  });

  // Visual QA on 16ea3bb2ab: Figma shows MINE as a caps header without a count, and Matrix Store selected while the Store is open.
  it("Mine is a caps section header without a count, and Matrix Store is selected while the Store tab is active", () => {
    const { rerender } = render(<AppsSidebarPane source={source()} onOpenStore={() => undefined} />);
    const mine = screen.getByRole("group", { name: "Mine" });
    expect(mine.querySelector(".st-section-header")?.textContent).toBe("Mine");
    expect(mine.querySelector(".mxst-apps-pane__group")).toBeNull();
    expect(mine.classList.contains("mxst-apps-pane__group")).toBe(true);
    expect(screen.getByRole("treeitem", { name: "Matrix Store" }).getAttribute("aria-selected")).toBe("false");
    rerender(<AppsSidebarPane source={source({ useStoreOpen: () => true })} onOpenStore={() => undefined} />);
    expect(screen.getByRole("treeitem", { name: "Matrix Store" }).getAttribute("aria-selected")).toBe("true");
  });

  it("search filters the apps and says when nothing matches", () => {
    render(<AppsSidebarPane source={source()} onOpenStore={() => undefined} />);
    const search = screen.getByRole("searchbox", { name: "Search apps" });
    fireEvent.change(search, { target: { value: "notes" } });
    expect(within(screen.getByRole("group", { name: "Mine" })).getAllByRole("treeitem").map(row => row.getAttribute("aria-label"))).toEqual(["Interview notes"]);
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText("No apps match “zzz”")).toBeTruthy();
  });

  it("without a New app action there is no New app row; a failed list says so and retries", () => {
    const retry = vi.fn();
    render(<AppsSidebarPane source={source({ newApp: undefined, useApps: () => ({ status: "error", retry }) })} onOpenStore={() => undefined} />);
    expect(screen.queryByRole("treeitem", { name: /New app/ })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Your apps couldn't load.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  // Fidelity (fid-shell on 3835b447f6) vs Figma 3b.8 Apps 3037:3129. Faults: no Recently used, Org
  // apps or Shared with me sections; the Store row on a grid icon instead of the Store glyph.
  it("adds Recently used, Org apps by org and Shared with me when the host has them, each row with its meta", () => {
    const recent = [{ ...apps[0]!, id: "expense", name: "Expense approvals", detail: "2m" }];
    const groups = [
      { name: "Finance", items: [{ id: "org-expense", name: "Expense approvals", iconUrl: "", path: "apps/expense", role: "admin" as const }] },
      { name: "Ops", items: [{ id: "suppliers", name: "Supplier directory", iconUrl: "", path: "apps/suppliers", role: "editor" as const }] },
    ];
    const shared = [{ id: "q1", name: "Q1 planning board", iconUrl: "", path: "apps/q1", detail: "Yuhan" }];
    render(<AppsSidebarPane source={source({ useRecent: () => ({ status: "ready", items: recent }), useOrgApps: () => ({ status: "ready", groups }), useShared: () => ({ status: "ready", items: shared }) })} onOpenStore={() => undefined} />);
    expect(Array.from(document.querySelectorAll(".st-section-header")).map(h => h.textContent)).toEqual(["Recently used", "Mine", "Org apps", "Shared with me"]);
    expect(within(screen.getByRole("group", { name: "Recently used" })).getByText("2m")).toBeTruthy();
    const org = screen.getByRole("group", { name: "Org apps" });
    expect(within(org).getByRole("group", { name: "Finance" })).toBeTruthy();
    expect(within(within(org).getByRole("group", { name: "Finance" })).getByText("Admin").classList.contains("mxst-apps-pane__pill")).toBe(true);
    expect(within(within(org).getByRole("group", { name: "Ops" })).getByText("Editor")).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Shared with me" })).getByText("Yuhan")).toBeTruthy();
    // Search narrows every section; arrows move through all of them.
    fireEvent.change(screen.getByRole("searchbox", { name: "Search apps" }), { target: { value: "expense" } });
    expect(screen.getAllByRole("treeitem").map(r => r.getAttribute("aria-label"))).toEqual(["New app", "Matrix Store", "Expense approvals", "Expense approvals"]);
  });

  // Integration lead on 717782a38d (3b.8 pair): MINE listed the default apps Matrix ships, which the
  // grid itself calls Built in. Figma's MINE holds only apps the owner made. Codex r10 P2-5: Store
  // installs (a starter, a community app) are not the owner's either.
  it("keeps apps Matrix ships and Store installs out of Mine, still lists them in Recently used, and says when Mine is empty", () => {
    const chess = { id: "chess", name: "Chess", iconUrl: "", path: "apps/games/chess", origin: "system" as const };
    const folio = { id: "folio", name: "Folio", iconUrl: "", path: "apps/folio", origin: "store" as const };
    const withChess = { status: "ready" as const, items: [...apps, chess, folio] };
    const { unmount } = render(<AppsSidebarPane source={source({ useApps: () => withChess, useRecent: () => ({ status: "ready", items: [chess] }) })} onOpenStore={() => undefined} />);
    expect(within(screen.getByRole("group", { name: "Mine" })).queryByRole("treeitem", { name: "Chess" })).toBeNull();
    expect(within(screen.getByRole("group", { name: "Mine" })).queryByRole("treeitem", { name: "Folio" })).toBeNull();
    expect(within(screen.getByRole("group", { name: "Recently used" })).getByRole("treeitem", { name: "Chess" })).toBeTruthy();
    unmount();
    render(<AppsSidebarPane source={source({ useApps: () => ({ status: "ready", items: [chess] }) })} onOpenStore={() => undefined} />);
    expect(within(screen.getByRole("group", { name: "Mine" })).getByText("Apps you make show up here.")).toBeTruthy();
  });

  it("takes a row's origin from the computer, and from the manifest author only when the computer sends none", () => {
    expect(appsPaneOrigin("store", true)).toEqual({ origin: "store" });
    expect(appsPaneOrigin("owner", false)).toEqual({ origin: "owner" });
    expect(appsPaneOrigin(undefined, true)).toEqual({ origin: "system" });
    expect(appsPaneOrigin(undefined, false)).toEqual({});
  });

  it("shows no extra section the host does not supply, and the Store row carries the Store glyph", () => {
    render(<AppsSidebarPane source={source()} onOpenStore={() => undefined} />);
    expect(Array.from(document.querySelectorAll(".st-section-header")).map(h => h.textContent)).toEqual(["Mine"]);
    expect(screen.getByRole("treeitem", { name: "Matrix Store" }).querySelector("svg.mxst-store-glyph")).toBeTruthy();
  });

  // Fidelity: rows rendered ~18 px because the scrolling body let them shrink; Figma rows are 28 px.
  it("keeps sidebar rows at their full height inside the scrolling body", async () => {
    const { readFile } = await import("node:fs/promises");
    const css = await readFile("packages/ui/src/store/store.css", "utf8");
    expect(css).toMatch(/\.mxst-apps-pane__body \.st-row[^{]*\{[^}]*flex:\s*none/);
  });

  // Recently used on both hosts: the apps open now, most recent first, from the host's own windows/tabs.
  it("Recently used lists the open apps most recent first, at most three, and nothing unknown", () => {
    const ready = { status: "ready" as const, items: apps };
    expect(recentAppsPaneList(ready, ["todo", "gone", "launch-checklist", "todo"], "id")).toEqual({ status: "ready", items: [apps[2], apps[0]] });
    expect(recentAppsPaneList(ready, ["apps/interview-notes"], "path")).toEqual({ status: "ready", items: [apps[1]] });
    expect(recentAppsPaneList({ status: "loading" }, ["todo"], "id")).toEqual({ status: "loading" });
    expect(recentAppsPaneList(ready, apps.map(app => app.id).concat("x"), "id").status === "ready" && (recentAppsPaneList(ready, apps.map(app => app.id), "id") as { items: unknown[] }).items.length).toBe(3);
  });

  it("registers one Apps pane on the Apps rail behind the Store flag", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const dispose = registerStoreAppsPane(host, source());
    const again = registerStoreAppsPane(host, source());
    const pane = sidebarPanes.get("apps");
    expect(pane?.railId).toBe("apps");
    expect(pane?.flag).toBe(STORE_STUDIO_FLAG);
    again();
    expect(sidebarPanes.get("apps")).toBeTruthy();
    dispose();
    expect(sidebarPanes.get("apps")).toBeUndefined();
  });

  it("adds New app to the New… menu (L7.1) behind the Store flag, opening the agent like the pane's New app row", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const newApp = vi.fn();
    const dispose = registerStoreAppsPane(host, source({ newApp }));
    const action = createActions.get("store.new-app");
    expect(action).toMatchObject({ label: "New app", flag: STORE_STUDIO_FLAG, icon: AppWindow });
    action!.run();
    expect(newApp).toHaveBeenCalledTimes(1);
    dispose();
    expect(createActions.get("store.new-app")).toBeUndefined();
    // A host with no way to start an app gets no row.
    const without = registerStoreAppsPane(host, source({ newApp: undefined }));
    expect(createActions.get("store.new-app")).toBeUndefined();
    without();
  });
});

it("Apps without Store keeps search and new app, and hides the gated Store row", () => {
  render(<AppsSidebarPane source={source()} />);
  expect(screen.getByPlaceholderText("Search apps")).toBeTruthy();
  expect(screen.getByText("New app")).toBeTruthy();
  expect(screen.queryByText("Matrix Store")).toBeNull();
});
