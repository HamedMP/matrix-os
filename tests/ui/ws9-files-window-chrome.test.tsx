// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import {
  FilesExplorer,
  clearFilesListingCacheForTests,
  createGatewayFilesProvider,
  type FilesComputer,
  type FilesProvider,
} from "../../packages/ui/src/files";
import { WindowChromeProvider } from "../../packages/ui/src/desktop";

/**
 * Figma 36.1 `3151:102837` and spec 2787 F-1/D-13: a Files window has one set of traffic lights,
 * in Files' own top row with its folder tabs and "Search all computers"; the path bar, view switcher
 * and preview toggle sit in a second row above the sidebar, list and preview.
 */
function gatewayProvider(homePath: string): FilesProvider {
  const app = new Hono();
  registerFileRoutes(app, { homePath });
  return createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    return app.request(`${url.pathname}${url.search}`, { method: init?.method });
  }) as typeof fetch);
}

let homePath: string;
const main = (): FilesComputer => ({ id: "computer:main", name: "Main computer", kind: "cloud", status: "online", provider: gatewayProvider(homePath) });

beforeEach(() => {
  clearFilesListingCacheForTests();
  homePath = mkdtempSync(join(tmpdir(), "ws9-files-chrome-"));
  mkdirSync(join(homePath, "docs"));
  writeFileSync(join(homePath, "docs", "notes.md"), "# Notes");
  writeFileSync(join(homePath, "readme.md"), "# Hi");
});

afterEach(() => {
  cleanup();
  rmSync(homePath, { recursive: true, force: true });
});

describe("Files window chrome (Figma 36.1)", () => {
  it("puts the window's traffic lights, folder tabs and search in one top row above the path bar and sidebar", async () => {
    const onPointerDown = vi.fn();
    render(
      <WindowChromeProvider value={{ controls: <span data-testid="traffic-lights" />, dragHandlers: { onPointerDown } }}>
        <FilesExplorer computers={[main()]} />
      </WindowChromeProvider>,
    );
    const top = await screen.findByRole("toolbar", { name: "Files window" });
    expect(within(top).getByTestId("traffic-lights")).toBeTruthy();
    expect(within(top).getByRole("tablist", { name: "Folder tabs" })).toBeTruthy();
    expect(within(top).getByRole("searchbox", { name: "Search all computers" })).toBeTruthy();
    expect(within(top).queryByRole("navigation", { name: "Path" })).toBeNull();

    // Row order: top row, then the path bar, then the sidebar.
    const path = screen.getByRole("navigation", { name: "Path" });
    const sidebar = screen.getByRole("navigation", { name: "Files sidebar" });
    expect(top.compareDocumentPosition(path) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(path.compareDocumentPosition(sidebar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Empty top-row space drags the window; the tabs and search do not.
    fireEvent.pointerDown(top);
    expect(onPointerDown).toHaveBeenCalledOnce();
    fireEvent.pointerDown(within(top).getByRole("searchbox", { name: "Search all computers" }));
    expect(onPointerDown).toHaveBeenCalledOnce();
  });

  it("claims the window's chrome while it draws the controls, and releases it on unmount", async () => {
    const release = vi.fn();
    const claim = vi.fn(() => release);
    const view = render(
      <WindowChromeProvider value={{ controls: <span data-testid="traffic-lights" />, claim }}>
        <FilesExplorer computers={[main()]} />
      </WindowChromeProvider>,
    );
    await screen.findByTestId("traffic-lights");
    expect(claim).toHaveBeenCalledOnce();
    view.unmount();
    expect(release).toHaveBeenCalledOnce();
  });

  it("works without a window host: no traffic lights, same rows", async () => {
    render(<FilesExplorer computers={[main()]} />);
    const top = await screen.findByRole("toolbar", { name: "Files window" });
    expect(within(top).getByRole("tablist", { name: "Folder tabs" })).toBeTruthy();
    expect(top.querySelector("[data-files-window-controls]")).toBeNull();
  });

  it("the Studio right-panel variant has no tabs row", async () => {
    render(<FilesExplorer computers={[main()]} variant="panel" />);
    await screen.findByRole("navigation", { name: "Path" });
    expect(screen.queryByRole("toolbar", { name: "Files window" })).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Folder tabs" })).toBeNull();
  });
});

describe("Files folder tabs (spec 2787 F-1)", () => {
  it("names the tab after its folder, opens new tabs at Home and remembers each tab's folder", async () => {
    render(<FilesExplorer computers={[main()]} />);
    const tabs = await screen.findByRole("tablist", { name: "Folder tabs" });
    expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Home"]);

    fireEvent.doubleClick(await screen.findByText("docs"));
    await screen.findByText("notes.md");
    expect(within(tabs).getByRole("tab", { selected: true }).textContent).toBe("docs");

    fireEvent.click(within(tabs).getByRole("button", { name: "New folder tab" }));
    expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["docs", "Home"]);
    expect(within(tabs).getByRole("tab", { selected: true }).textContent).toBe("Home");
    await screen.findByText("readme.md");

    fireEvent.click(within(tabs).getByRole("tab", { name: "docs" }));
    await screen.findByText("notes.md");
    expect(screen.queryByText("readme.md")).toBeNull();
  });

  it("closes a tab only while another is open, and selects its neighbour", async () => {
    render(<FilesExplorer computers={[main()]} />);
    const tabs = await screen.findByRole("tablist", { name: "Folder tabs" });
    expect(within(tabs).queryByRole("button", { name: /Close tab/ })).toBeNull();
    fireEvent.click(within(tabs).getByRole("button", { name: "New folder tab" }));
    expect(within(tabs).getAllByRole("button", { name: /Close tab/ })).toHaveLength(2);

    fireEvent.click(within(tabs).getAllByRole("button", { name: /Close tab/ })[1]!);
    await waitFor(() => expect(within(tabs).getAllByRole("tab")).toHaveLength(1));
    expect(within(tabs).getByRole("tab", { selected: true }).textContent).toBe("Home");
    expect(within(tabs).queryByRole("button", { name: /Close tab/ })).toBeNull();
  });
});
