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
import { createProjectManager } from "../../packages/gateway/src/project-manager.js";
import { registerProjectMetadataRoutes } from "../../packages/gateway/src/project-metadata-routes.js";
import { createProjectFilesLocationService, createProjectMetadataService } from "../../packages/gateway/src/project-metadata.js";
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
  let projectId: string;
  const opened: string[] = [];
  const filesRequests: string[] = [];
  let projectsDown = false;
  const ownerScope = { type: "user" as const, id: "owner" };

  beforeEach(async () => {
    clearFilesListingCacheForTests();
    opened.length = 0;
    filesRequests.length = 0;
    projectsDown = false;
    homePath = mkdtempSync(join(tmpdir(), "ws9-panel-"));
    // An imported folder: its home-relative path ("work/site") is not projects/<slug>, so only the
    // gateway's answer can find it.
    const project = join(homePath, "work/site");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(join(project, "src/app.ts"), "export function render() {}\n");
    writeFileSync(join(project, "README.md"), "# Site\n");
    git(project, "init", "-q");
    git(project, "add", "README.md");
    git(project, "commit", "-q", "-m", "init");
    writeFileSync(join(project, "README.md"), "# Site\nrender here\n");
    const projectManager = createProjectManager({ homePath });
    const created = await projectManager.createProject({ mode: "folder", name: "Site", slug: "site", path: "work/site", ownerScope });
    if (!created.ok) throw new Error("fixture failed");
    projectId = created.project.id;
    const app = new Hono();
    registerFileRoutes(app, { homePath });
    registerWs9Routes(app, { homePath, env: { MATRIX_FLAGS: "all" } });
    // The gateway's real files-location route (workspace-routes registers the same; its terminal imports don't load in jsdom).
    const workspace = new Hono();
    registerProjectMetadataRoutes(workspace, {
      filesLocation: createProjectFilesLocationService({ homePath, projectManager }),
      update: createProjectMetadataService({ homePath, projectManager }),
      getOwnerScope: () => ownerScope,
      principalError: () => new Response(null, { status: 401 }),
      admit: async () => ({ ok: false, status: 503, body: { error: "unused" } }),
    });
    computer = {
      id: "computer:main", name: "Main computer", kind: "cloud", status: "online",
      provider: createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname.startsWith("/api/projects/") && projectsDown) return new Response(null, { status: 503 });
        if (url.pathname.startsWith("/api/projects/")) return workspace.request(`${url.pathname}${url.search}`, { method: init?.method });
        filesRequests.push(url.searchParams.get("path") ?? url.searchParams.get("root") ?? "");
        return app.request(`${url.pathname}${url.search}`, { method: init?.method });
      }) as typeof fetch),
    };
  });

  afterEach(() => {
    cleanup();
    rmSync(homePath, { recursive: true, force: true });
  });

  const tabs = () => createWs9RightPanelTabs({ computerFor: (id) => id === computer.id ? computer : null });
  // What the hosts pass (WS-3 panel context): the gateway's absolute folder plus the project's identity.
  const context = () => ({
    computerId: "computer:main",
    projectPath: join(homePath, "work/site"),
    project: { id: projectId, slug: "site" },
    openFile: (path: string, options?: { line?: number }) => { opened.push(options?.line ? `${path}:${options.line}` : path); },
  });

  it("shows the project's files with git markers, the same rows as the window", async () => {
    const Tab = tabs().find((entry) => entry.id === "files")!.component;
    const { unmount } = render(<Tab context={context()} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='README.md'] [data-git-marker='M']")).toBeTruthy());
    expect(document.querySelector("[data-files-explorer='panel']")).toBeTruthy();
    const panelRows = [...document.querySelectorAll("[data-file-row]")].map((row) => row.getAttribute("data-file-row"));
    unmount();
    render(<FilesExplorer computers={[computer]} initialLocation={{ computerId: computer.id, path: "work/site" }} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='README.md']")).toBeTruthy());
    expect([...document.querySelectorAll("[data-file-row]")].map((row) => row.getAttribute("data-file-row"))).toEqual(panelRows);
  });

  it("searches the project with toggles and opens a match at its line", async () => {
    const Tab = tabs().find((entry) => entry.id === "search")!.component;
    render(<Tab context={context()} />);
    // The panel asks the computer for the folder first.
    fireEvent.change(await screen.findByRole("searchbox", { name: "Search in project" }), { target: { value: "render" } });
    const panel = screen.getByRole("region", { name: "Search" });
    await waitFor(() => expect(within(panel).getByText(/2 results in 2 files/)).toBeTruthy(), { timeout: 5_000 });
    expect(within(panel).getAllByText("render").length).toBeGreaterThan(0);
    fireEvent.click(panel.querySelector("[data-search-hit='work/site/src/app.ts:1']")!);
    expect(opened).toEqual(["work/site/src/app.ts:1"]);
    fireEvent.click(screen.getByRole("button", { name: "Match case" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search in project" }), { target: { value: "RENDER" } });
    await waitFor(() => expect(within(panel).getByText("No results")).toBeTruthy(), { timeout: 5_000 });
  });

  // Live QA 3b.6/3b.14: the absolute folder went straight to /api/files ("~//home/…", empty tree).
  it("never sends the absolute folder to the computer's Files API", async () => {
    const Tab = tabs().find((entry) => entry.id === "files")!.component;
    render(<Tab context={context()} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='README.md']")).toBeTruthy());
    expect(filesRequests.length).toBeGreaterThan(0);
    expect(filesRequests.filter((path) => path.startsWith("/"))).toEqual([]);
  });

  it("finds the folder by slug when the project list has no id", async () => {
    const Tab = tabs().find((entry) => entry.id === "files")!.component;
    render(<Tab context={{ ...context(), project: { id: null, slug: "site" } }} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='README.md']")).toBeTruthy());
  });

  it("says the files aren't available when the computer can't place the project", async () => {
    const Tab = tabs().find((entry) => entry.id === "search")!.component;
    render(<Tab context={{ ...context(), project: { id: null, slug: "gone" } }} />);
    expect(await screen.findByText("This project's files aren't available on this computer.")).toBeTruthy();
    expect(screen.queryByRole("searchbox", { name: "Search in project" })).toBeNull();
  });

  // UI review P2: a failed lookup (offline, 5xx, timeout) is not "this computer can't place it"; it says so
  // and offers Retry.
  it("offers Retry when the project lookup fails, then shows the files", async () => {
    projectsDown = true;
    const Tab = tabs().find((entry) => entry.id === "files")!.component;
    render(<Tab context={context()} />);
    expect(await screen.findByText("Couldn't find the project's files.")).toBeTruthy();
    expect(screen.queryByText("This project's files aren't available on this computer.")).toBeNull();
    projectsDown = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(document.querySelector("[data-file-row='README.md']")).toBeTruthy());
  });

  it("uses the folder as given on a computer whose files are addressed by absolute path (this computer)", async () => {
    const listed: string[] = [];
    const { projectRoot: _unused, ...local } = createGatewayFilesProvider("http://gateway.test", (async () => Response.json({ entries: [], nextCursor: null })) as typeof fetch);
    const provider = { ...local, list: async (path: string) => { listed.push(path); return { entries: [], nextCursor: null }; } };
    const mac: FilesComputer = { id: "local", name: "This computer", kind: "local", status: "online", provider } as FilesComputer;
    const Tab = createWs9RightPanelTabs({ computerFor: () => mac }).find((entry) => entry.id === "files")!.component;
    render(<Tab context={{ ...context(), computerId: "local", projectPath: "/Users/me/site" }} />);
    await waitFor(() => expect(listed).toContain("/Users/me/site"));
  });
});
