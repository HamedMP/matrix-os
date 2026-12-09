// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

/**
 * Figma 36.1 `3151:102837`: the path row ends with the view switcher, a sidebar toggle, the
 * preview toggle and a `…` folder menu; the preview pane offers "Ask agent about this file"
 * and "Open terminal here" (`3151:102650`).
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
  vi.stubGlobal("PointerEvent", MouseEvent);
  homePath = mkdtempSync(join(tmpdir(), "ws9-files-path-row-"));
  mkdirSync(join(homePath, "docs"));
  writeFileSync(join(homePath, "readme.md"), "# Hi");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  rmSync(homePath, { recursive: true, force: true });
});

async function selectRow(name: string) {
  const row = await screen.findByText(name, { selector: "[data-file-row] *" });
  fireEvent.click(row.closest("[data-file-row]")!);
}

describe("Files path row and preview actions (Figma 36.1)", () => {
  it("orders the path row's right end as view, sidebar, preview, then the folder menu", async () => {
    render(<FilesExplorer computers={[main()]} />);
    await screen.findByText("readme.md");

    const path = screen.getByRole("navigation", { name: "Path" });
    const row = path.parentElement!;
    const labels = within(row).getAllByRole("button").map((button) => button.getAttribute("aria-label")).filter(Boolean);
    const tail = labels.slice(labels.indexOf("Icons"));
    expect(tail).toEqual(["Icons", "List", "Columns", "Gallery", "Hide sidebar", "Hide preview", "More folder actions"]);
  });

  it("hides and shows the sidebar from its toggle", async () => {
    render(<FilesExplorer computers={[main()]} />);
    await screen.findByText("readme.md");

    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    expect(screen.queryByRole("navigation", { name: "Files sidebar" })).toBeNull();
    const show = screen.getByRole("button", { name: "Show sidebar" });
    expect(show.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(show);
    expect(screen.getByRole("navigation", { name: "Files sidebar" })).toBeTruthy();
  });

  it("opens the folder menu with the same actions as right-clicking the folder", async () => {
    const onOpenTerminal = vi.fn();
    const onAskAgent = vi.fn();
    render(<FilesExplorer computers={[main()]} onOpenTerminal={onOpenTerminal} onAskAgent={onAskAgent} />);
    await screen.findByText("readme.md");

    fireEvent.keyDown(screen.getByRole("button", { name: "More folder actions" }), { key: "Enter" });
    const menu = await screen.findByRole("menu", { name: "More folder actions" });
    expect(within(menu).getByRole("menuitem", { name: "New folder" })).toBeTruthy();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Terminal here" }));
    expect(onOpenTerminal).toHaveBeenCalledWith(expect.objectContaining({ id: "computer:main" }), "");
  });

  it("asks the agent about the previewed file and opens a terminal in its folder", async () => {
    const onOpenTerminal = vi.fn();
    const onAskAgent = vi.fn();
    render(<FilesExplorer computers={[main()]} onOpenTerminal={onOpenTerminal} onAskAgent={onAskAgent} />);
    await selectRow("readme.md");

    const preview = await screen.findByRole("complementary", { name: "Preview of readme.md" });
    fireEvent.click(within(preview).getByRole("button", { name: "Ask agent about this file" }));
    expect(onAskAgent).toHaveBeenCalledWith(expect.objectContaining({ id: "computer:main" }), ["readme.md"]);
    fireEvent.click(within(preview).getByRole("button", { name: "Open terminal here" }));
    expect(onOpenTerminal).toHaveBeenCalledWith(expect.objectContaining({ id: "computer:main" }), "");
  });

  it("opens the terminal inside a previewed folder", async () => {
    const onOpenTerminal = vi.fn();
    render(<FilesExplorer computers={[main()]} onOpenTerminal={onOpenTerminal} />);
    await selectRow("docs");

    const preview = await screen.findByRole("complementary", { name: "Preview of docs" });
    fireEvent.click(within(preview).getByRole("button", { name: "Open terminal here" }));
    expect(onOpenTerminal).toHaveBeenCalledWith(expect.objectContaining({ id: "computer:main" }), "docs");
  });

  it("leaves out preview actions the host does not offer", async () => {
    render(<FilesExplorer computers={[main()]} />);
    await selectRow("readme.md");

    const preview = await screen.findByRole("complementary", { name: "Preview of readme.md" });
    expect(within(preview).queryByRole("button", { name: "Ask agent about this file" })).toBeNull();
    expect(within(preview).queryByRole("button", { name: "Open terminal here" })).toBeNull();
  });
});
