// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { FilesExplorer, FolderFilesTab, clearFilesListingCacheForTests, createGatewayFilesProvider, useFolderItemCount, type FilesComputer } from "../../packages/ui/src/files";

/**
 * Figma 99.1 Folder page (3613:6), Files tab (fid-team's FolderPage mounts it; the shell owns the header, tabs,
 * "Live in this folder" and the 99.3 empty start). The tab is a Finder-like list of the folder, rooted at the
 * home-relative path WS-4's folder-metadata returns; useFolderItemCount gives the header and tab badge the count.
 */
let home = "";
let computer: FilesComputer;

beforeEach(() => {
  clearFilesListingCacheForTests();
  home = mkdtempSync(join(tmpdir(), "ws9-folder-tab-"));
  mkdirSync(join(home, "work/site/src"), { recursive: true });
  mkdirSync(join(home, "work/empty"), { recursive: true });
  writeFileSync(join(home, "work/site/README.md"), "# Site\n");
  writeFileSync(join(home, "work/site/.env"), "SECRET=1\n");
  const app = new Hono();
  registerFileRoutes(app, { homePath: home });
  computer = {
    id: "computer:main", name: "Main computer", kind: "cloud", status: "online",
    provider: createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      return app.request(`${url.pathname}${url.search}`, { method: init?.method });
    }) as typeof fetch),
  };
});
afterEach(() => { cleanup(); rmSync(home, { recursive: true, force: true }); });

describe("Folder page · Files tab (99.1)", () => {
  it("lists the folder's items with name, kind, size and modified, and no project pill", async () => {
    render(<FolderFilesTab computer={computer} path="work/site" />);
    await waitFor(() => expect(document.querySelector("[data-file-row='README.md']")).toBeTruthy());
    expect(document.querySelector("[data-file-row='src']")).toBeTruthy();
    expect(document.querySelector("[data-file-row='.env']")).toBeNull();
    // Figma 99.1 (visual-qa/figma-live/3613-6.png): Name, Kind, Modified, Size; folders show "—"; today's files "Today 10:12".
    const headers = [...document.querySelectorAll("[data-files-list-header] [role=columnheader]")].map((cell) => cell.textContent);
    expect(headers).toEqual(["Name", "Kind", "Modified", "Size"]);
    const cells = (name: string) => [...document.querySelectorAll(`[data-file-row='${name}'] [data-file-meta]`)].map((cell) => cell.textContent);
    expect(cells("src")[0]).toBe("Folder");
    expect(cells("src")[2]).toBe("—");
    expect(cells("README.md")[1]).toMatch(/^Today \d{2}:\d{2}$/);
    expect(cells("README.md")[2]).not.toBe("—");
    expect(screen.queryByText(/^project$/i)).toBeNull();
    expect(document.querySelector("[data-files-explorer='window']")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Path" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Forward" })).toBeNull();
  });

  // Review nit: the tab stays inside its folder.
  it("never goes above the folder", async () => {
    render(<FolderFilesTab computer={computer} path="work/site" />);
    await waitFor(() => expect(document.querySelector("[data-file-row='README.md']")).toBeTruthy());
    fireEvent.keyDown(document.querySelector("[data-files-explorer]")!, { key: "ArrowUp", metaKey: true, ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelector("[data-file-row='README.md']")).toBeTruthy();
    expect(document.querySelector("[data-file-row='empty']")).toBeNull();
  });

  // Review P2: a home folder page ('' root) still opens its subfolders.
  it("opens subfolders of a home folder page", async () => {
    render(<FolderFilesTab computer={computer} path="" />);
    await waitFor(() => expect(document.querySelector("[data-file-row='work']")).toBeTruthy());
    fireEvent.doubleClick(document.querySelector("[data-file-row='work']")!);
    await waitFor(() => expect(document.querySelector("[data-file-row='site']")).toBeTruthy());
    expect(screen.queryByRole("navigation", { name: "Path" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Up one folder" }));
    await waitFor(() => expect(document.querySelector("[data-file-row='work']")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Up one folder" })).toBeNull();
  });

  it.each(["window", "panel"] as const)("keeps path and history controls in the regular Files %s", async (variant) => {
    render(<FilesExplorer computers={[computer]} initialLocation={{ computerId: computer.id, path: "work/site" }} variant={variant} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='src']")).toBeTruthy());
    expect(screen.getByRole("navigation", { name: "Path" })).toBeTruthy();
    fireEvent.doubleClick(document.querySelector("[data-file-row='src']")!);
    await waitFor(() => expect(document.querySelector("[data-file-row='src']")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(document.querySelector("[data-file-row='src']")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(document.querySelector("[data-file-row='src']")).toBeNull());
  });

  it("counts the items Files shows, for the header and tab badge (0 = the page's empty start)", async () => {
    const counted = renderHook(() => useFolderItemCount(computer, "work/site"));
    expect(counted.result.current).toBeNull();
    await waitFor(() => expect(counted.result.current).toBe(2));
    const empty = renderHook(() => useFolderItemCount(computer, "work/empty"));
    await waitFor(() => expect(empty.result.current).toBe(0));
  });

  it("has no count for a folder that can't be listed", async () => {
    const missing = renderHook(() => useFolderItemCount(computer, "work/gone"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(missing.result.current).toBeNull();
  });
});
