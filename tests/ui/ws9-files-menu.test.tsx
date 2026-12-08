// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileJobRoutes } from "../../packages/gateway/src/file-jobs/routes.js";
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

  // Detects: Esc on a new folder trashing a folder that holds hidden files or symlinks (the listing shows neither).
  it("Esc keeps a new folder that received a hidden file, and nothing goes to Trash", async () => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='draft.md']")).toBeTruthy());
    fireEvent.contextMenu(document.querySelector("[data-files-scroll]")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: /New folder/ }));
    const input = await screen.findByRole("textbox", { name: "Rename untitled folder" }, { timeout: 5000 });
    // An agent or a terminal drops a dotfile into it while the name is still being typed.
    writeFileSync(join(homePath, "untitled folder", ".env"), "SECRET=1");
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Rename untitled folder" })).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(readdirSync(join(homePath, "untitled folder"))).toEqual([".env"]);
    expect(existsSync(join(homePath, ".trash"))).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Detects: New folder adopting a folder another writer made under the same name a moment earlier.
  it("New folder takes the next free name when its first choice was just created by someone else", async () => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='draft.md']")).toBeTruthy());
    // Created after the window listed the folder, so the window still thinks the name is free.
    mkdirSync(join(homePath, "untitled folder"));
    writeFileSync(join(homePath, "untitled folder", "theirs.md"), "theirs");
    fireEvent.contextMenu(document.querySelector("[data-files-scroll]")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: /New folder/ }));
    const input = await screen.findByRole("textbox", { name: "Rename untitled folder 2" }, { timeout: 5000 });
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(existsSync(join(homePath, "untitled folder 2"))).toBe(false));
    expect(readdirSync(join(homePath, "untitled folder"))).toEqual(["theirs.md"]);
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

describe("WS-9 B3 file jobs in Files", () => {
  let homePath: string;

  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
    clearFilesListingCacheForTests();
    homePath = mkdtempSync(join(tmpdir(), "ws9-jobs-ui-"));
    for (const name of ["one.png", "two.png"]) writeFileSync(join(homePath, name), name);
  });

  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    rmSync(homePath, { recursive: true, force: true });
  });

  function jobsComputer(): FilesComputer {
    const app = new Hono();
    registerFileRoutes(app, { homePath });
    registerFileJobRoutes(app, { homePath, enabled: () => true, ownerOf: () => "owner-1" });
    const provider = createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: init?.body });
    }) as typeof fetch);
    return { id: "computer:main", name: "Main computer", kind: "cloud", status: "online", provider };
  }

  it("compresses from the menu, extracts the archive, and renames several files with a preview", async () => {
    render(<FilesExplorer computers={[jobsComputer()]} />);
    const row = (name: string) => waitFor(() => {
      const element = document.querySelector(`[data-file-row='${name}']`);
      if (!element) throw new Error("not yet");
      return element;
    });
    fireEvent.contextMenu(await row("one.png"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Compress" }));
    expect(await screen.findByText("Compressed to “one.png.zip”")).toBeTruthy();
    fireEvent.contextMenu(await row("one.png.zip"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Extract" }));
    // "one.png" is taken by the file itself, so the archive extracts into "one.png 2".
    await waitFor(() => expect(existsSync(join(homePath, "one.png 2", "one.png"))).toBe(true));

    // Let the listing settle after the extract (rows are reused by position) before selecting.
    await row("one.png 2");
    fireEvent.click(await row("two.png"));
    fireEvent.click(await row("one.png"), { metaKey: true });
    fireEvent.contextMenu(await row("one.png"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
    const dialog = await screen.findByRole("dialog", { name: "Rename 2 items" });
    fireEvent.change(within(dialog).getByLabelText("Find"), { target: { value: ".png" } });
    fireEvent.change(within(dialog).getByLabelText("Replace with"), { target: { value: ".jpg" } });
    expect(within(dialog).getByText("one.png → one.jpg")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename 2" }));
    await waitFor(() => expect(readdirSync(homePath).filter((name) => name.endsWith(".jpg")).sort()).toEqual(["one.jpg", "two.jpg"]));
  });
});
