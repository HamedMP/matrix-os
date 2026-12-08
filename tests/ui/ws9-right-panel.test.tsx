// @vitest-environment jsdom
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
import {
  FilesExplorer,
  createWs9RightPanelTabs,
  clearFilesListingCacheForTests,
  createGatewayFilesProvider,
  type FilesComputer,
} from "../../packages/ui/src/files";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
  cwd, encoding: "utf8",
  env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
});

describe("WS-9 B6 Studio right panel: Files and Search tabs", () => {
  it("says to open a project when nothing is focused", () => {
    const [FilesTab] = createWs9RightPanelTabs({ computerFor: () => null }).map((tab) => tab.component);
    render(<FilesTab context={{ computerId: null, projectPath: null, openFile: () => {} }} />);
    expect(screen.getByText("Open a project to see its files.")).toBeTruthy();
    cleanup();
  });

  let homePath: string;
  let computer: FilesComputer;
  const opened: string[] = [];

  beforeEach(() => {
    clearFilesListingCacheForTests();
    opened.length = 0;
    homePath = mkdtempSync(join(tmpdir(), "ws9-panel-"));
    const project = join(homePath, "projects/site");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(join(project, "src/app.ts"), "export function render() {}\n");
    writeFileSync(join(project, "README.md"), "# Site\n");
    git(project, "init", "-q");
    git(project, "add", "README.md");
    git(project, "commit", "-q", "-m", "init");
    writeFileSync(join(project, "README.md"), "# Site\nrender here\n");
    const app = new Hono();
    registerFileRoutes(app, { homePath });
    registerWs9Routes(app, { homePath, env: { MATRIX_FLAGS: "all" } });
    computer = {
      id: "computer:main", name: "Main computer", kind: "cloud", status: "online",
      provider: createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        return app.request(`${url.pathname}${url.search}`, { method: init?.method });
      }) as typeof fetch),
    };
  });

  afterEach(() => {
    cleanup();
    rmSync(homePath, { recursive: true, force: true });
  });

  const tabs = () => createWs9RightPanelTabs({ computerFor: (id) => id === computer.id ? computer : null });
  const context = {
    computerId: "computer:main",
    projectPath: "projects/site",
    openFile: (path: string, options?: { line?: number }) => opened.push(options?.line ? `${path}:${options.line}` : path),
  };

  it("shows the project's files with git markers, the same rows as the window", async () => {
    const Tab = tabs().find((entry) => entry.id === "files")!.component;
    const { unmount } = render(<Tab context={context} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='README.md'] [data-git-marker='M']")).toBeTruthy());
    expect(document.querySelector("[data-files-explorer='panel']")).toBeTruthy();
    const panelRows = [...document.querySelectorAll("[data-file-row]")].map((row) => row.getAttribute("data-file-row"));
    unmount();
    render(<FilesExplorer computers={[computer]} initialLocation={{ computerId: computer.id, path: "projects/site" }} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='README.md']")).toBeTruthy());
    expect([...document.querySelectorAll("[data-file-row]")].map((row) => row.getAttribute("data-file-row"))).toEqual(panelRows);
  });

  it("searches the project with toggles and opens a match at its line", async () => {
    const Tab = tabs().find((entry) => entry.id === "search")!.component;
    render(<Tab context={context} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search in project" }), { target: { value: "render" } });
    const panel = screen.getByRole("region", { name: "Search" });
    await waitFor(() => expect(within(panel).getByText(/2 results in 2 files/)).toBeTruthy(), { timeout: 5_000 });
    expect(within(panel).getAllByText("render").length).toBeGreaterThan(0);
    fireEvent.click(panel.querySelector("[data-search-hit='projects/site/src/app.ts:1']")!);
    expect(opened).toEqual(["projects/site/src/app.ts:1"]);
    fireEvent.click(screen.getByRole("button", { name: "Match case" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search in project" }), { target: { value: "RENDER" } });
    await waitFor(() => expect(within(panel).getByText("No results")).toBeTruthy(), { timeout: 5_000 });
  });
});
