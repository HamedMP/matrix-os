// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { createFileTagsRecentsRepository } from "../../packages/gateway/src/files/tags-recents-repository.js";
import { registerFileTagsRecentsRoutes } from "../../packages/gateway/src/files/tags-recents-routes.js";
import { FilesExplorer, clearFilesListingCacheForTests, createGatewayFilesProvider, type FilesComputer } from "../../packages/ui/src/files";

describe("WS-9 B3 tags and recents in Files", () => {
  let homePath: string;
  let db: Kysely<any>;
  let computer: FilesComputer;

  beforeEach(async () => {
    clearFilesListingCacheForTests();
    homePath = mkdtempSync(join(tmpdir(), "ws9-tags-ui-"));
    mkdirSync(join(homePath, "docs"));
    writeFileSync(join(homePath, "docs", "plan.md"), "# Plan");
    writeFileSync(join(homePath, "docs", "notes.md"), "# Notes");
    const pglite = await KyselyPGlite.create();
    db = new Kysely<any>({ dialect: pglite.dialect });
    const repository = createFileTagsRecentsRepository(db);
    await repository.bootstrap();
    const app = new Hono();
    registerFileRoutes(app, { homePath, getOwnerId: () => "owner-1", onMoved: (ownerId, moves) => repository.movePaths(ownerId, moves) });
    registerFileTagsRecentsRoutes(app, { homePath, repository, ownerOf: () => "owner-1", enabled: () => true });
    computer = {
      id: "computer:main", name: "Main computer", kind: "cloud", status: "online",
      provider: createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: init?.body });
      }) as typeof fetch),
    };
  });

  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await db.destroy();
    rmSync(homePath, { recursive: true, force: true });
  });

  it("tags a file from the menu, shows its dot, and lists it under the tag", async () => {
    render(<FilesExplorer computers={[computer]} initialLocation={{ computerId: computer.id, path: "docs" }} />);
    const row = await waitFor(() => {
      const element = document.querySelector("[data-file-row='plan.md']");
      if (!element) throw new Error("not yet");
      return element;
    });
    fireEvent.contextMenu(row);
    const tags = await screen.findByRole("menuitem", { name: /Tags/ });
    fireEvent.keyDown(tags, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Red" }));
    await waitFor(() => expect(document.querySelector("[data-file-row='plan.md'] [data-file-tags='red']")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Red" }));
    const collection = await screen.findByRole("region", { name: "Red tag" });
    await waitFor(() => expect(within(collection).getByText("docs/plan.md")).toBeTruthy());
    fireEvent.click(collection.querySelector("[data-collection-item='docs/plan.md']")!);
    await waitFor(() => expect(document.querySelector("[data-file-row='plan.md'][aria-selected='true']")).toBeTruthy());
  });

  it("keeps a renamed file's tag dot once the folder reloads", async () => {
    await createFileTagsRecentsRepository(db).setTag("owner-1", "docs/plan.md", "red", true);
    const tags = computer.provider!.tags!;
    // The computer moves the tag as part of the rename: the window sends no second request that could fail on its own.
    let clientMoves = 0;
    computer = { ...computer, provider: { ...computer.provider!, tags: { ...tags, move: async () => { clientMoves += 1; throw new Error("the window must not move tags itself"); } } } };
    render(<FilesExplorer computers={[computer]} initialLocation={{ computerId: computer.id, path: "docs" }} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='plan.md'] [data-file-tags='red']")).toBeTruthy());
    fireEvent.click(document.querySelector("[data-file-row='plan.md']")!);
    fireEvent.contextMenu(document.querySelector("[data-file-row='plan.md']")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await screen.findByRole("textbox", { name: "Rename plan.md" });
    fireEvent.change(input, { target: { value: "roadmap.md" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(document.querySelector("[data-file-row='roadmap.md'] [data-file-tags='red']")).toBeTruthy());
    expect(clientMoves).toBe(0);
  });

  it("records opened files under Recent", async () => {
    const opened: string[] = [];
    render(<FilesExplorer computers={[computer]} initialLocation={{ computerId: computer.id, path: "docs" }} onOpenFile={(_computer, path) => opened.push(path)} />);
    await waitFor(() => expect(document.querySelector("[data-file-row='notes.md']")).toBeTruthy());
    fireEvent.doubleClick(document.querySelector("[data-file-row='notes.md']")!);
    expect(opened).toEqual(["docs/notes.md"]);
    fireEvent.click(screen.getByRole("button", { name: "Recent files" }));
    const recent = await screen.findByRole("region", { name: "Recent files" });
    await waitFor(() => expect(within(recent).getByText("docs/notes.md")).toBeTruthy());
  });
});
