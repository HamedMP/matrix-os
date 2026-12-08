// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { registerWs9Routes } from "../../packages/gateway/src/server/ws9-routes.js";
import {
  FilesExplorer,
  buildFileMenuItems,
  clearFilesListingCacheForTests,
  createGatewayFilesProvider,
  type FilesComputer,
} from "../../packages/ui/src/files";

function computerFor(homePath: string): FilesComputer {
  const app = new Hono();
  registerFileRoutes(app, { homePath });
  registerWs9Routes(app, { homePath, env: { MATRIX_FLAGS: "all" } });
  const provider = createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: init?.body });
  }) as typeof fetch);
  return { id: "computer:main", name: "Main computer", kind: "cloud", status: "online", provider };
}

const visibleHome = (homePath: string) => readdirSync(homePath).filter((name) => !name.startsWith(".")).sort();

describe("WS-9 B3 file menu model", () => {
  it("keeps Figma 36.6 order and hides items without their interface", () => {
    const noop = () => {};
    const labels = buildFileMenuItems({
      open: noop,
      openWith: [{ kind: "action", id: "m", label: "Matrix editor", onSelect: noop }],
      askAgent: noop,
      duplicate: noop,
      rename: noop,
      versionHistory: noop,
      copyPath: noop,
      trash: noop,
    }).map((item) => item.kind === "separator" ? "—" : item.label);
    expect(labels).toEqual(["Open", "Open with", "Ask agent", "—", "Duplicate", "Rename", "—", "Version history", "Copy path", "—", "Move to Trash"]);
    expect(buildFileMenuItems({ copyPath: noop }).map((item) => item.kind === "separator" ? "—" : item.label)).toEqual(["Copy path"]);
  });
});

describe("WS-9 B3 file menu on a real gateway", () => {
  let homePath: string;

  beforeEach(() => {
    clearFilesListingCacheForTests();
    homePath = mkdtempSync(join(tmpdir(), "ws9-menu-"));
    writeFileSync(join(homePath, "draft.md"), "# Draft\n");
  });

  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    rmSync(homePath, { recursive: true, force: true });
  });

  async function openMenuOn(name: string) {
    const row = await waitFor(() => {
      const element = document.querySelector(`[data-file-row='${name}']`);
      if (!element) throw new Error("row not rendered");
      return element;
    });
    fireEvent.contextMenu(row);
    return screen.findByRole("menu");
  }

  it("renames inline from the menu", async () => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await openMenuOn("draft.md");
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const input = await screen.findByRole("textbox", { name: "Rename draft.md" });
    fireEvent.change(input, { target: { value: "final.md" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(visibleHome(homePath)).toEqual(["final.md"]));
    await waitFor(() => expect(document.querySelector("[data-file-row='final.md']")).toBeTruthy());
  });

  it("moves to Trash with a 5 s Undo that puts it back", async () => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await openMenuOn("draft.md");
    fireEvent.click(screen.getByRole("menuitem", { name: /Move to Trash/ }));
    await waitFor(() => expect(visibleHome(homePath)).toEqual([]));
    expect(await screen.findByText("Moved “draft.md” to Trash")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(visibleHome(homePath)).toEqual(["draft.md"]));
  });

  it("duplicates a file", async () => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await openMenuOn("draft.md");
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    await waitFor(() => expect(visibleHome(homePath).length).toBe(2));
  });

  it("adds New folder already in rename, and Esc removes the empty new folder (D-20)", async () => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='draft.md']")).toBeTruthy());
    fireEvent.contextMenu(document.querySelector("[data-files-scroll]")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: /New folder/ }));
    const input = await screen.findByRole("textbox", { name: "Rename untitled folder" }, { timeout: 5000 });
    expect(existsSync(join(homePath, "untitled folder"))).toBe(true);
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(existsSync(join(homePath, "untitled folder"))).toBe(false));
  });

  it("names a new folder with Enter", async () => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='draft.md']")).toBeTruthy());
    fireEvent.contextMenu(document.querySelector("[data-files-scroll]")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: /New folder/ }));
    // mkdir + a listing reload (which runs git status) can take over a second on a loaded machine.
    const input = await screen.findByRole("textbox", { name: "Rename untitled folder" }, { timeout: 5000 });
    fireEvent.change(input, { target: { value: "Projects" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(visibleHome(homePath)).toEqual(["Projects", "draft.md"]));
  });

  it("never reuses an existing untitled folder, so Esc can't trash its contents", async () => {
    mkdirSync(join(homePath, "untitled folder"));
    writeFileSync(join(homePath, "untitled folder", "keep.md"), "keep");
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='untitled folder']")).toBeTruthy());
    fireEvent.contextMenu(document.querySelector("[data-files-scroll]")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: /New folder/ }));
    const input = await screen.findByRole("textbox", { name: "Rename untitled folder 2" }, { timeout: 5000 });
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(existsSync(join(homePath, "untitled folder 2"))).toBe(false));
    expect(existsSync(join(homePath, "untitled folder", "keep.md"))).toBe(true);
  });

  it("puts a trashed file back on its own computer even after switching to another", async () => {
    const otherHome = mkdtempSync(join(tmpdir(), "ws9-menu-other-"));
    try {
      const other = { ...computerFor(otherHome), id: "computer:build", name: "Build" };
      render(<FilesExplorer computers={[computerFor(homePath), other]} />);
      await openMenuOn("draft.md");
      fireEvent.click(screen.getByRole("menuitem", { name: /Move to Trash/ }));
      await waitFor(() => expect(visibleHome(homePath)).toEqual([]));
      fireEvent.click(screen.getByRole("button", { name: "Build, online" }));
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
      await waitFor(() => expect(visibleHome(homePath)).toEqual(["draft.md"]));
      expect(visibleHome(otherHome)).toEqual([]);
    } finally {
      rmSync(otherHome, { recursive: true, force: true });
    }
  });
});
