// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppsSidebarPane, type AppsPaneApp, type AppsPaneSource } from "../../../packages/ui/src/store/AppsSidebarPane.js";
import { registerStoreAppsPane } from "../../../packages/ui/src/store/apps-pane-registration.js";
import { sidebarPanes } from "../../../packages/ui/src/studio/registry/registries.js";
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
});
