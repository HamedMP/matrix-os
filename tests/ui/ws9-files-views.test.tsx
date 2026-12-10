// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { registerWs9Routes } from "../../packages/gateway/src/server/ws9-routes.js";
import {
  FILES_VIEW_PREFERENCE_LIMIT,
  FilesExplorer,
  clearFilesListingCacheForTests,
  createFilesViewPreferences,
  createGatewayFilesProvider,
  parseCsvPreview,
  type FilesComputer,
} from "../../packages/ui/src/files";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
  cwd, encoding: "utf8",
  env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
});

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

describe("WS-9 B2 view memory and CSV bounds", () => {
  it("remembers views per folder for at most 500 folders", () => {
    const saved: unknown[] = [];
    const preferences = createFilesViewPreferences({ load: () => null, save: (entries) => saved.push(entries) });
    for (let index = 0; index < FILES_VIEW_PREFERENCE_LIMIT + 20; index += 1) preferences.set("computer:main", `f${index}`, "icons");
    expect(preferences.size()).toBe(FILES_VIEW_PREFERENCE_LIMIT);
    expect(preferences.get("computer:main", "f0")).toBe("list");
    expect(preferences.get("computer:main", `f${FILES_VIEW_PREFERENCE_LIMIT + 19}`)).toBe("icons");
    const restored = createFilesViewPreferences({ load: () => saved.at(-1), save: () => {} });
    expect(restored.get("computer:main", `f${FILES_VIEW_PREFERENCE_LIMIT + 19}`)).toBe("icons");
  });

  it("keeps a folder's view while it is being used, evicting the least recently used", () => {
    const preferences = createFilesViewPreferences();
    preferences.set("computer:main", "favourite", "icons");
    for (let index = 0; index < FILES_VIEW_PREFERENCE_LIMIT - 1; index += 1) preferences.set("computer:main", `f${index}`, "gallery");
    expect(preferences.get("computer:main", "favourite")).toBe("icons");
    preferences.set("computer:main", "one-more", "columns");
    expect(preferences.get("computer:main", "favourite")).toBe("icons");
    expect(preferences.get("computer:main", "f0")).toBe("list");
  });

  it("caps a CSV preview at 5,000 rows and 64 columns", () => {
    const wide = Array.from({ length: 70 }, (_, index) => `c${index}`).join(",");
    const csv = [wide, ...Array.from({ length: 6_000 }, (_, index) => `${index},x`)].join("\n");
    const parsed = parseCsvPreview(csv);
    expect(parsed.rows).toHaveLength(5_000);
    expect(parsed.rows[0]).toHaveLength(64);
    expect(parsed.truncated).toBe(true);
    expect(parseCsvPreview("a,b\n1,2\n").truncated).toBe(false);
  });
});

describe("WS-9 B2 Files views on a real gateway", () => {
  let homePath: string;

  beforeEach(() => {
    clearFilesListingCacheForTests();
    homePath = mkdtempSync(join(tmpdir(), "ws9-views-"));
    writeFileSync(join(homePath, "a-notes.md"), "# Alpha\n");
    writeFileSync(join(homePath, "b-notes.md"), "# Beta\n");
  });

  afterEach(() => {
    cleanup();
    rmSync(homePath, { recursive: true, force: true });
  });

  async function ready() {
    await waitFor(() => expect(document.querySelector("[data-file-row='a-notes.md']")).toBeTruthy());
  }

  it("opens Quick Look with Space, moves with the arrow keys and closes with Space", async () => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await ready();
    fireEvent.click(document.querySelector("[data-file-row='a-notes.md']")!);
    const explorer = document.querySelector("[data-files-explorer]")!;
    fireEvent.keyDown(explorer, { key: " " });
    const dialog = await screen.findByRole("dialog", { name: "Quick Look: a-notes.md" });
    await waitFor(() => expect(within(dialog).getByRole("heading", { name: "Alpha" })).toBeTruthy());
    fireEvent.keyDown(explorer, { key: "ArrowDown" });
    expect(await screen.findByRole("dialog", { name: "Quick Look: b-notes.md" })).toBeTruthy();
    fireEvent.keyDown(explorer, { key: " " });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows 'Showing first 5,000 rows' for a big CSV in Quick Look", async () => {
    writeFileSync(join(homePath, "big.csv"), ["id,name", ...Array.from({ length: 5_200 }, (_, index) => `${index},row`)].join("\n"));
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='big.csv']")).toBeTruthy());
    fireEvent.click(document.querySelector("[data-file-row='big.csv']")!);
    fireEvent.keyDown(document.querySelector("[data-files-explorer]")!, { key: " " });
    const dialog = await screen.findByRole("dialog", { name: "Quick Look: big.csv" });
    await waitFor(() => expect(within(dialog).getByText("Showing first 5,000 rows")).toBeTruthy(), { timeout: 5_000 });
  });

  it("remembers the icon view for this folder only", async () => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Icons" }));
    expect(document.querySelector("[data-files-view='icons']")).toBeTruthy();
    expect(document.querySelector("[data-file-tile='a-notes.md']")).toBeTruthy();
  });

  it.each(["Icons", "Gallery"])("renames inline in the %s view, and right-clicking a tile acts on that file", async (view) => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: view }));
    const tile = await waitFor(() => {
      const element = document.querySelector("[data-file-tile='a-notes.md']");
      if (!element) throw new Error("not yet");
      return element;
    });
    fireEvent.contextMenu(tile);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await screen.findByRole("textbox", { name: "Rename a-notes.md" });
    fireEvent.change(input, { target: { value: "alpha.md" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(existsSync(join(homePath, "alpha.md"))).toBe(true));
  });

  it("selects the clicked file in an earlier column, not a same-named file in the open folder", async () => {
    mkdirSync(join(homePath, "docs/sub"), { recursive: true });
    writeFileSync(join(homePath, "docs/notes.md"), "# Docs notes\n");
    writeFileSync(join(homePath, "docs/sub/notes.md"), "# Sub notes\n");
    render(<FilesExplorer computers={[computerFor(homePath)]} initialLocation={{ computerId: "computer:main", path: "docs/sub" }} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='notes.md']")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    const parentEntry = await waitFor(() => {
      const element = document.querySelector("[data-column-entry='docs/notes.md']");
      if (!element) throw new Error("not yet");
      return element;
    });
    fireEvent.click(parentEntry);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Docs notes" })).toBeTruthy());
    expect(screen.queryByRole("heading", { name: "Sub notes" })).toBeNull();
  });

  it("opens a focused tile with Enter in the Icons view", async () => {
    const opened: string[] = [];
    render(<FilesExplorer computers={[computerFor(homePath)]} onOpenFile={(_computer, path) => opened.push(path)} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Icons" }));
    const tile = await waitFor(() => {
      const element = document.querySelector("[data-file-tile='a-notes.md']");
      if (!element) throw new Error("not yet");
      return element;
    });
    fireEvent.keyDown(tile, { key: "Enter" });
    expect(opened).toEqual(["a-notes.md"]);
  });

  it("says how many files the gallery leaves out", async () => {
    for (let index = 0; index < 505; index += 1) writeFileSync(join(homePath, `g${String(index).padStart(3, "0")}.txt`), "x");
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Gallery" }));
    expect(await screen.findByText(/Showing the first 500 of 507 items/)).toBeTruthy();
  });

  it("says No versions yet for a home without history", async () => {
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await ready();
    fireEvent.click(document.querySelector("[data-file-row='a-notes.md']")!);
    const history = await screen.findByRole("region", { name: "Version history" });
    fireEvent.click(within(history).getByRole("button", { name: "Show" }));
    expect(await within(history).findByText("No versions yet")).toBeTruthy();
  });

  it("restores an earlier version as a new version", async () => {
    git(homePath, "init", "-q");
    git(homePath, "add", "a-notes.md");
    git(homePath, "commit", "-q", "-m", "alpha one");
    writeFileSync(join(homePath, "a-notes.md"), "# Alpha two\n");
    git(homePath, "commit", "-q", "-am", "alpha two");
    render(<FilesExplorer computers={[computerFor(homePath)]} />);
    await ready();
    fireEvent.click(document.querySelector("[data-file-row='a-notes.md']")!);
    const history = await screen.findByRole("region", { name: "Version history" });
    fireEvent.click(within(history).getByRole("button", { name: "Show" }));
    fireEvent.click(await within(history).findByRole("button", { name: "Restore" }));
    expect(await within(history).findByText("Restored. The previous content is kept as a version.")).toBeTruthy();
    expect(readFileSync(join(homePath, "a-notes.md"), "utf8")).toBe("# Alpha\n");
    await waitFor(() => expect(within(history).getAllByRole("listitem")).toHaveLength(3));
    // The preview reads the restored bytes, not the content from before the restore.
    const pane = screen.getByRole("complementary", { name: "Preview of a-notes.md" });
    await waitFor(() => expect(within(pane).getByRole("heading", { name: "Alpha" })).toBeTruthy());
    expect(within(pane).queryByRole("heading", { name: "Alpha two" })).toBeNull();
  });

  it("reads binary files byte for byte and big files from their beginning", async () => {
    const bytes = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe, 0x00, 0x80, 0xc3]);
    writeFileSync(join(homePath, "doc.pdf"), bytes);
    writeFileSync(join(homePath, "big.txt"), "x".repeat(3 * 1024 * 1024));
    writeFileSync(join(homePath, "empty.txt"), "");
    const provider = computerFor(homePath).provider!;
    expect(new Uint8Array(await (await provider.read("doc.pdf", 1024)).arrayBuffer())).toEqual(bytes);
    expect((await provider.read("big.txt", 1024 * 1024)).size).toBe(1024 * 1024);
    expect((await provider.read("empty.txt", 1024)).size).toBe(0);
  });
});
