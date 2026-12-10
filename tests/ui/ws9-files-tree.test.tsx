// @vitest-environment jsdom
// Figma 3b.6 "Files · right panel" `3037:2100`: the project as a tree. Faults detected: folders that can't be opened in
// place, files that don't open, git markers lost, the name filter doing nothing, keyboard users stuck, and a denied
// folder blanking the tree instead of saying so.
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { registerWs9Routes } from "../../packages/gateway/src/server/ws9-routes.js";
import { createWs9RightPanelTabs, clearFilesListingCacheForTests, createGatewayFilesProvider, type FilesComputer } from "../../packages/ui/src/files";
import { FilesProviderError } from "../../packages/ui/src/files/files-provider";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
  cwd, encoding: "utf8",
  env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
});

describe("Files right panel as a tree (Figma 3b.6)", () => {
  let homePath: string;
  let computer: FilesComputer;
  const opened: string[] = [];

  beforeEach(() => {
    clearFilesListingCacheForTests();
    opened.length = 0;
    homePath = mkdtempSync(join(tmpdir(), "ws9-tree-"));
    const project = join(homePath, "projects/site");
    mkdirSync(join(project, "src/terminal"), { recursive: true });
    writeFileSync(join(project, "src/terminal/reconnect.ts"), "export const reconnect = 1;\n");
    writeFileSync(join(project, "src/app.ts"), "export function render() {}\n");
    writeFileSync(join(project, "README.md"), "# Site\n");
    git(project, "init", "-q");
    git(project, "add", "--", "README.md", "src");
    git(project, "commit", "-q", "-m", "init");
    writeFileSync(join(project, "README.md"), "# Site\nchanged\n");
    const app = new Hono();
    registerFileRoutes(app, { homePath });
    registerWs9Routes(app, { homePath, env: { MATRIX_FLAGS: "all" } });
    computer = {
      id: "computer:main", name: "Main computer", kind: "cloud", status: "online",
      provider: {
        ...createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input));
          return app.request(`${url.pathname}${url.search}`, { method: init?.method });
        }) as typeof fetch),
        // The gateway's answer for this project (the files-location route is covered in ws9-right-panel).
        projectRoot: async () => "projects/site",
      },
    };
  });

  afterEach(() => {
    cleanup();
    rmSync(homePath, { recursive: true, force: true });
  });

  function renderTab() {
    const Tab = createWs9RightPanelTabs({ computerFor: (id) => (id === computer.id ? computer : null) }).find((entry) => entry.id === "files")!.component;
    return render(<Tab context={{ computerId: "computer:main", projectPath: join(homePath, "projects/site"), project: { id: null, slug: "site" }, openFile: (path: string) => opened.push(path) }} />);
  }

  it("shows the project root as a tree with git markers, opens folders in place and files on click", async () => {
    renderTab();
    const tree = await screen.findByRole("tree", { name: "Files in site" });
    expect(screen.getByText("~/projects/site")).toBeTruthy();
    await waitFor(() => expect(tree.querySelector("[data-file-row='README.md'] [data-git-marker='M']")).toBeTruthy());
    expect(tree.closest(".ph-no-capture")).toBeTruthy();
    const src = within(tree).getByRole("treeitem", { name: "src" });
    expect(src.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(src);
    const terminal = await within(tree).findByRole("treeitem", { name: "terminal" });
    expect(src.getAttribute("aria-expanded")).toBe("true");
    expect(terminal.getAttribute("aria-level")).toBe("2");
    fireEvent.click(terminal);
    fireEvent.click(await within(tree).findByRole("treeitem", { name: "reconnect.ts" }));
    expect(opened).toEqual(["projects/site/src/terminal/reconnect.ts"]);
    fireEvent.click(src);
    await waitFor(() => expect(within(tree).queryByRole("treeitem", { name: "terminal" })).toBeNull());
  });

  it("filters loaded rows by name and keeps folders that lead to a match", async () => {
    renderTab();
    const tree = await screen.findByRole("tree", { name: "Files in site" });
    fireEvent.click(await within(tree).findByRole("treeitem", { name: "src" }));
    await within(tree).findByRole("treeitem", { name: "app.ts" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search files" }), { target: { value: "APP" } });
    await waitFor(() => expect(within(tree).queryByRole("treeitem", { name: "README.md" })).toBeNull());
    expect(within(tree).getByRole("treeitem", { name: "src" })).toBeTruthy();
    expect(within(tree).getByRole("treeitem", { name: "app.ts" })).toBeTruthy();
    expect(within(tree).queryByRole("treeitem", { name: "terminal" })).toBeNull();
  });

  it("moves with the arrow keys: Down to the next row, Right opens a folder, Left closes it, Enter opens a file", async () => {
    renderTab();
    const tree = await screen.findByRole("tree", { name: "Files in site" });
    const src = await within(tree).findByRole("treeitem", { name: "src" });
    src.focus();
    fireEvent.keyDown(src, { key: "ArrowRight" });
    await within(tree).findByRole("treeitem", { name: "app.ts" });
    fireEvent.keyDown(src, { key: "ArrowDown" });
    const next = document.activeElement as HTMLElement;
    expect(next.getAttribute("aria-level")).toBe("2");
    fireEvent.keyDown(next, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(src);
    fireEvent.keyDown(src, { key: "ArrowLeft" });
    await waitFor(() => expect(src.getAttribute("aria-expanded")).toBe("false"));
    const readme = within(tree).getByRole("treeitem", { name: "README.md" });
    readme.focus();
    fireEvent.keyDown(readme, { key: "Enter" });
    expect(opened).toEqual(["projects/site/README.md"]);
  });

  it("opens the folders that hold changes down to the changed files, and a folder the user closes stays closed", async () => {
    const project = join(homePath, "projects/site");
    writeFileSync(join(project, "src/terminal/reconnect.ts"), "export const reconnect = 2;\n");
    writeFileSync(join(project, "src/terminal/reconnect-timer.ts"), "export const RECONNECT_MS = 2000;\n");
    renderTab();
    const tree = await screen.findByRole("tree", { name: "Files in site" });
    const changed = await within(tree).findByRole("treeitem", { name: "reconnect.ts" });
    expect(within(tree).getByRole("treeitem", { name: "src" }).getAttribute("aria-expanded")).toBe("true");
    expect(within(tree).getByRole("treeitem", { name: "terminal" }).getAttribute("aria-expanded")).toBe("true");
    expect(changed.querySelector("[data-git-marker='M']")).toBeTruthy();
    expect((await within(tree).findByRole("treeitem", { name: "reconnect-timer.ts" })).querySelector("[data-git-marker='U']")).toBeTruthy();
    const src = within(tree).getByRole("treeitem", { name: "src" });
    fireEvent.click(src);
    await waitFor(() => expect(within(tree).queryByRole("treeitem", { name: "terminal" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Refresh files" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(src.getAttribute("aria-expanded")).toBe("false");
  });

  it("the filter button shows only changed files and the folders that lead to them", async () => {
    writeFileSync(join(homePath, "projects/site/src/terminal/reconnect.ts"), "export const reconnect = 2;\n");
    renderTab();
    const tree = await screen.findByRole("tree", { name: "Files in site" });
    await within(tree).findByRole("treeitem", { name: "reconnect.ts" });
    expect(within(tree).getByRole("treeitem", { name: "app.ts" })).toBeTruthy();
    const filter = screen.getByRole("button", { name: "Show changed files only" });
    expect(filter.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(filter);
    expect(filter.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(within(tree).queryByRole("treeitem", { name: "app.ts" })).toBeNull());
    for (const name of ["README.md", "src", "terminal", "reconnect.ts"]) expect(within(tree).getByRole("treeitem", { name })).toBeTruthy();
    fireEvent.click(filter);
    expect(await within(tree).findByRole("treeitem", { name: "app.ts" })).toBeTruthy();
  });

  it("says when a folder can't be read instead of showing an empty tree", async () => {
    computer = { ...computer, provider: { ...computer.provider!, list: async () => { throw new FilesProviderError("no_access"); } } };
    renderTab();
    expect(await screen.findByText(/can't be opened with your account/)).toBeTruthy();
  });
});
