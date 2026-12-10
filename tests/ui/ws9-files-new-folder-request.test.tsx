// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { registerWs9Routes } from "../../packages/gateway/src/server/ws9-routes.js";
import { createProjectManager } from "../../packages/gateway/src/project-manager.js";
import { registerProjectMetadataRoutes } from "../../packages/gateway/src/project-metadata-routes.js";
import { createProjectFilesLocationService, createProjectMetadataService } from "../../packages/gateway/src/project-metadata.js";
import { FilesExplorer, clearFilesListingCacheForTests, createGatewayFilesProvider, type FilesComputer } from "../../packages/ui/src/files";

/**
 * Figma L7.1 New… › New folder (t1jb: in the active tab's project folder on its computer, else its home). Studio
 * hands Files a one-shot request with the project; Files asks the computer where the project lives
 * (files-location), goes there and starts the inline New folder ("untitled folder", already in rename).
 */
const ownerScope = { type: "user" as const, id: "owner" };
let homePath: string;
let computer: FilesComputer;
let projectId: string;
let projectsDown = false;
let listingDown = false;

beforeEach(async () => {
  clearFilesListingCacheForTests();
  projectsDown = false;
  listingDown = false;
  homePath = mkdtempSync(join(tmpdir(), "ws9-new-folder-"));
  // An imported folder: only the gateway's answer finds "work/site".
  mkdirSync(join(homePath, "work/site"), { recursive: true });
  writeFileSync(join(homePath, "work/site/README.md"), "# Site\n");
  const projectManager = createProjectManager({ homePath });
  const created = await projectManager.createProject({ mode: "folder", name: "Site", slug: "site", path: "work/site", ownerScope });
  if (!created.ok) throw new Error("fixture failed");
  projectId = created.project.id;
  const files = new Hono();
  registerFileRoutes(files, { homePath });
  registerWs9Routes(files, { homePath, env: { MATRIX_FLAGS: "all" } });
  const projects = new Hono();
  registerProjectMetadataRoutes(projects, {
    filesLocation: createProjectFilesLocationService({ homePath, projectManager }),
    update: createProjectMetadataService({ homePath, projectManager }),
    getOwnerScope: () => ownerScope,
    principalError: () => new Response(null, { status: 401 }),
    admit: async () => ({ ok: false, status: 503, body: { error: "unused" } }),
  });
  const provider = createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (projectsDown && url.pathname.startsWith("/api/projects/")) return new Response(null, { status: 503 });
    if (listingDown && url.pathname === "/api/files/list" && url.searchParams.get("path") === "work/site") return new Response(null, { status: 500 });
    const app = url.pathname.startsWith("/api/projects/") ? projects : files;
    return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: init?.body });
  }) as typeof fetch);
  computer = { id: "computer:main", name: "Main computer", kind: "cloud", status: "online", provider };
});

afterEach(() => {
  cleanup();
  rmSync(homePath, { recursive: true, force: true });
});

describe("Files › New folder request (L7.1)", () => {
  it("creates the folder in the project's folder and starts renaming it", async () => {
    const request = { location: { computerId: computer.id, path: "" }, project: { id: projectId, slug: "site" }, action: "new-folder" as const };
    render(<FilesExplorer computers={[computer]} request={request} />);
    expect(await screen.findByRole("textbox", { name: "Rename untitled folder" }, { timeout: 5000 })).toBeTruthy();
    expect(existsSync(join(homePath, "work/site/untitled folder"))).toBe(true);
    expect(existsSync(join(homePath, "untitled folder"))).toBe(false);
  });

  it("uses the computer's home when no project is active", async () => {
    const request = { location: { computerId: computer.id, path: "" }, project: null, action: "new-folder" as const };
    render(<FilesExplorer computers={[computer]} request={request} />);
    expect(await screen.findByRole("textbox", { name: "Rename untitled folder" }, { timeout: 5000 })).toBeTruthy();
    expect(existsSync(join(homePath, "untitled folder"))).toBe(true);
  });

  it("falls back to home when the computer can't place the project", async () => {
    const request = { location: { computerId: computer.id, path: "" }, project: { id: null, slug: "gone" }, action: "new-folder" as const };
    render(<FilesExplorer computers={[computer]} request={request} />);
    expect(await screen.findByRole("textbox", { name: "Rename untitled folder" }, { timeout: 5000 })).toBeTruthy();
    await waitFor(() => expect(existsSync(join(homePath, "untitled folder"))).toBe(true));
  });

  // UI review P2: home is for no project or a project the computer doesn't have, never a failed lookup.
  it("creates nothing and says so when the project lookup fails", async () => {
    projectsDown = true;
    const request = { location: { computerId: computer.id, path: "" }, project: { id: projectId, slug: "site" }, action: "new-folder" as const };
    render(<FilesExplorer computers={[computer]} request={request} />);
    expect(await screen.findByText("Couldn't open the project's folder. Try again.", {}, { timeout: 5000 })).toBeTruthy();
    expect(existsSync(join(homePath, "untitled folder"))).toBe(false);
    expect(existsSync(join(homePath, "work/site/untitled folder"))).toBe(false);
  });

  it("creates nothing and says so when the project's folder can't be listed", async () => {
    listingDown = true;
    const request = { location: { computerId: computer.id, path: "" }, project: { id: projectId, slug: "site" }, action: "new-folder" as const };
    render(<FilesExplorer computers={[computer]} request={request} />);
    expect(await screen.findByText("Couldn't add a folder there. Try again.", {}, { timeout: 5000 })).toBeTruthy();
    expect(existsSync(join(homePath, "work/site/untitled folder"))).toBe(false);
  });

  // ENG-758: a request for a computer Files doesn't list says so instead of being dropped silently.
  it("says This computer's files aren't here yet for a This computer request it can't show", async () => {
    render(<FilesExplorer computers={[computer]} request={{ location: { computerId: "local", path: "/Users/me/site" } }} />);
    expect(await screen.findByText("This computer's files aren't in Files yet.")).toBeTruthy();
  });

  it("says a computer isn't available when Files doesn't list it", async () => {
    render(<FilesExplorer computers={[computer]} request={{ location: { computerId: "ssh:build-box", path: "/srv" } }} />);
    expect(await screen.findByText("That computer isn't available in Files.")).toBeTruthy();
  });

  it("only navigates for a plain request (no folder is created)", async () => {
    render(<FilesExplorer computers={[computer]} request={{ location: { computerId: computer.id, path: "work/site" } }} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='README.md']")).toBeTruthy());
    expect(existsSync(join(homePath, "work/site/untitled folder"))).toBe(false);
  });
});
