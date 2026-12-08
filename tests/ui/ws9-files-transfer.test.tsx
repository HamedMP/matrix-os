// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import {
  FilesExplorer,
  clearFilesListingCacheForTests,
  createGatewayFilesProvider,
  relayTransfer,
  type FilesComputer,
} from "../../packages/ui/src/files";

// jsdom has no <dialog> modal API; the shared Dialog needs it.
HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };

const homes: string[] = [];

function makeComputer(id: string, name: string, files: Record<string, string> = {}, failWrites = false): { computer: FilesComputer; home: string } {
  const home = mkdtempSync(join(tmpdir(), "ws9-transfer-"));
  homes.push(home);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(home, path, ".."), { recursive: true });
    writeFileSync(join(home, path), content);
  }
  const app = new Hono();
  registerFileRoutes(app, { homePath: home });
  const provider = createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (failWrites && init?.method === "PUT" && url.pathname === "/api/files/blob" && url.searchParams.get("path")?.endsWith("b.txt")) {
      return new Response("{}", { status: 500 });
    }
    const body = init?.body instanceof Blob ? await init.body.arrayBuffer() : init?.body;
    return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: body as BodyInit | undefined });
  }) as typeof fetch);
  return { computer: { id, name, kind: "cloud", status: "online", provider }, home };
}

afterEach(() => {
  cleanup();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const entry = (name: string, type: "file" | "directory" = "file", size = 1) => ({ name, type, gitStatus: null, size });

describe("WS-9 B5 relay copy and move between computers", () => {
  it("copies a folder tree to another computer", async () => {
    const source = makeComputer("computer:a", "Main", { "docs/a.txt": "A", "docs/sub/b.txt": "BB" });
    const dest = makeComputer("computer:b", "Build");
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "docs", entry: entry("docs", "directory") }],
      destFolder: "", move: false, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: false }),
    });
    expect(result).toMatchObject({ status: "done", copied: 2, sourceRemoved: false });
    expect(readFileSync(join(dest.home, "docs/sub/b.txt"), "utf8")).toBe("BB");
    expect(existsSync(join(source.home, "docs/a.txt"))).toBe(true);
  });

  it("resolves N conflicts with one 'Apply to all' answer", async () => {
    const source = makeComputer("computer:a", "Main", { "x/1.txt": "new1", "x/2.txt": "new2", "x/3.txt": "new3" });
    const dest = makeComputer("computer:b", "Build", { "x/1.txt": "old1", "x/2.txt": "old2", "x/3.txt": "old3" });
    let asked = 0;
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "x", entry: entry("x", "directory") }],
      destFolder: "", move: false, signal: new AbortController().signal, onProgress: () => {},
      onConflict: async () => { asked += 1; return { action: "replace", applyToAll: true }; },
    });
    expect(asked).toBe(1);
    expect(result.copied).toBe(3);
    expect(["1", "2", "3"].map((n) => readFileSync(join(dest.home, `x/${n}.txt`), "utf8"))).toEqual(["new1", "new2", "new3"]);
  });

  it("keeps both by writing a numbered copy", async () => {
    const source = makeComputer("computer:a", "Main", { "r.md": "new" });
    const dest = makeComputer("computer:b", "Build", { "r.md": "old" });
    await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "r.md", entry: entry("r.md") }],
      destFolder: "", move: false, signal: new AbortController().signal, onProgress: () => {},
      onConflict: async () => ({ action: "keep_both", applyToAll: false }),
    });
    expect(readdirSync(dest.home).sort()).toEqual(["r (2).md", "r.md"]);
    expect(readFileSync(join(dest.home, "r.md"), "utf8")).toBe("old");
  });

  it("a move removes the source only when every entry arrived; a partial failure leaves it intact", async () => {
    const okSource = makeComputer("computer:a", "Main", { "m/a.txt": "a" });
    const okDest = makeComputer("computer:b", "Build");
    const moved = await relayTransfer({
      source: okSource.computer, dest: okDest.computer, entries: [{ path: "m", entry: entry("m", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(moved.sourceRemoved).toBe(true);
    expect(existsSync(join(okSource.home, "m"))).toBe(false);
    expect(readFileSync(join(okDest.home, "m/a.txt"), "utf8")).toBe("a");

    const source = makeComputer("computer:c", "Main", { "p/a.txt": "a", "p/b.txt": "b" });
    const dest = makeComputer("computer:d", "Build", {}, true);
    const partial = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "p", entry: entry("p", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(partial.status).toBe("failed");
    expect(partial.sourceRemoved).toBe(false);
    expect(readdirSync(join(source.home, "p")).sort()).toEqual(["a.txt", "b.txt"]);
  });

  it("keeps the source of a move when Keep both runs out of names", async () => {
    const taken: Record<string, string> = { "r.md": "old" };
    for (let n = 2; n < 100; n += 1) taken[`r (${n}).md`] = "old";
    const source = makeComputer("computer:a", "Main", { "r.md": "new" });
    const dest = makeComputer("computer:b", "Build", taken);
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "r.md", entry: entry("r.md") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {},
      onConflict: async () => ({ action: "keep_both", applyToAll: false }),
    });
    expect(result).toMatchObject({ status: "failed", sourceRemoved: false });
    expect(result.failed).toEqual([{ path: "r.md", reason: "name_taken" }]);
    expect(readFileSync(join(source.home, "r.md"), "utf8")).toBe("new");
  });

  it("keeps the source of a move when a file appeared in it while copying", async () => {
    const source = makeComputer("computer:a", "Main", { "m/a.txt": "a" });
    const dest = makeComputer("computer:b", "Build");
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "m", entry: entry("m", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal,
      // An agent saves a new file into the source folder mid-move.
      onProgress: (progress) => { if (progress.doneEntries === 1) writeFileSync(join(source.home, "m/late.txt"), "late"); },
      onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result).toMatchObject({ status: "done", sourceRemoved: false, sourceChanged: true });
    expect(readFileSync(join(source.home, "m/late.txt"), "utf8")).toBe("late");
  });

  it("reports a folder that can't be created instead of moving past it", async () => {
    const source = makeComputer("computer:a", "Main", {});
    mkdirSync(join(source.home, "empty"));
    const dest = makeComputer("computer:b", "Build");
    const refusing = { ...dest.computer, provider: { ...dest.computer.provider!, mutate: { ...dest.computer.provider!.mutate!, mkdir: async () => { const { FilesProviderError } = await import("../../packages/ui/src/files"); throw new FilesProviderError("no_access"); } } } };
    const result = await relayTransfer({
      source: source.computer, dest: refusing, entries: [{ path: "empty", entry: entry("empty", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result).toMatchObject({ status: "failed", sourceRemoved: false });
    expect(existsSync(join(source.home, "empty"))).toBe(true);
  });

  it("stops on Cancel", async () => {
    const source = makeComputer("computer:a", "Main", { "c/1.txt": "1", "c/2.txt": "2" });
    const dest = makeComputer("computer:b", "Build");
    const controller = new AbortController();
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "c", entry: entry("c", "directory") }],
      destFolder: "", move: false, signal: controller.signal,
      onProgress: (progress) => { if (progress.doneEntries === 1) controller.abort(); },
      onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result.status).toBe("cancelled");
    expect(result.copied).toBe(1);
  });
});

describe("WS-9 B5 Copy to from the Files menu", () => {
  beforeEach(() => clearFilesListingCacheForTests());

  it("offers no Copy to / Move to while the transfer kill switch is on", async () => {
    const main = makeComputer("computer:a", "Main computer", { "plan.md": "mine" });
    const build = makeComputer("computer:b", "Build box");
    render(<FilesExplorer computers={[main.computer, build.computer]} transfersDisabled />);
    const row = await waitFor(() => {
      const element = document.querySelector("[data-file-row='plan.md']");
      if (!element) throw new Error("not yet");
      return element;
    });
    fireEvent.contextMenu(row);
    await screen.findByRole("menuitem", { name: /Move to Trash/ });
    expect(screen.queryByRole("menuitem", { name: /Copy to/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /^Move to$/ })).toBeNull();
  });

  it("copies through the menu, shows the route and asks about a conflict", async () => {
    const main = makeComputer("computer:a", "Main computer", { "plan.md": "mine" });
    const build = makeComputer("computer:b", "Build box", { "plan.md": "theirs" });
    render(<FilesExplorer computers={[main.computer, build.computer]} />);
    const row = await waitFor(() => {
      const element = document.querySelector("[data-file-row='plan.md']");
      if (!element) throw new Error("not yet");
      return element;
    });
    fireEvent.contextMenu(row);
    const copyTo = await screen.findByRole("menuitem", { name: /Copy to/ });
    fireEvent.keyDown(copyTo, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Build box" }));
    const dialog = await screen.findByRole("dialog", { name: "File already exists" });
    expect(dialog.textContent).toContain("already exists on Build box");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep both" }));
    const panel = await screen.findByRole("status", { name: "Transfer" });
    expect(panel.textContent).toContain("Main computer");
    expect(panel.textContent).toContain("Build box");
    await waitFor(() => expect(panel.querySelector("[data-transfer-result='done']")).toBeTruthy());
    expect(readdirSync(build.home).sort()).toEqual(["plan (2).md", "plan.md"]);
  });
});
