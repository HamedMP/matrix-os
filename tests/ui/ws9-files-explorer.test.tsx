// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { FilesListQuerySchema, encodeFilesListCursor } from "../../packages/contracts/src/files-api.js";
import {
  FilesExplorer,
  cachedFilesListing,
  clearFilesListingCacheForTests,
  createGatewayFilesProvider,
  setFilesListingScope,
  type FilesComputer,
  type FilesProvider,
} from "../../packages/ui/src/files";

function gatewayProvider(homePath: string): FilesProvider {
  const app = new Hono();
  registerFileRoutes(app, { homePath });
  return createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    return app.request(`${url.pathname}${url.search}`, { method: init?.method });
  }) as typeof fetch);
}

describe("WS-9 B1 FilesExplorer on a real gateway", () => {
  let homePath: string;
  let bigHome: string;

  beforeAll(() => {
    bigHome = mkdtempSync(join(tmpdir(), "ws9-files-big-"));
    mkdirSync(join(bigHome, "many"));
    for (let index = 0; index < 10_000; index += 1) writeFileSync(join(bigHome, "many", `f${String(index).padStart(5, "0")}.txt`), "");
  });

  afterAll(() => {
    rmSync(bigHome, { recursive: true, force: true });
  });

  beforeEach(() => {
    clearFilesListingCacheForTests();
    homePath = mkdtempSync(join(tmpdir(), "ws9-files-ui-"));
    mkdirSync(join(homePath, "docs"));
    writeFileSync(join(homePath, "docs", "notes.md"), "# Notes");
    writeFileSync(join(homePath, "readme.md"), "# Hi");
  });

  afterEach(() => {
    cleanup();
    rmSync(homePath, { recursive: true, force: true });
  });

  const main = (provider: FilesProvider, status: FilesComputer["status"] = "online"): FilesComputer => ({
    id: "computer:main", name: "Main computer", kind: "cloud", status, provider,
  });

  async function rows(): Promise<string[]> {
    await screen.findByRole("grid", { name: "Files" });
    return [...document.querySelectorAll("[data-file-row]")].map((row) => row.getAttribute("data-file-row") ?? "");
  }

  it("lists each computer with its status and browses folders through the path bar", async () => {
    const provider = gatewayProvider(homePath);
    render(<FilesExplorer computers={[
      main(provider),
      { id: "ssh:build", name: "build-server", kind: "ssh", status: "online", provider: null },
    ]} />);
    expect(screen.getByRole("button", { name: "Main computer, online" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "build-server, online" })).toBeTruthy();
    await waitFor(async () => expect(await rows()).toEqual(["docs", "readme.md"]));

    fireEvent.doubleClick(document.querySelector("[data-file-row='docs']")!);
    await waitFor(async () => expect(await rows()).toEqual(["notes.md"]));
    expect(screen.getByRole("button", { name: "docs" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(async () => expect(await rows()).toEqual(["docs", "readme.md"]));
  });

  it("lists Organization drives in the sidebar when the host offers them (Codex r3 P1)", async () => {
    const opened: string[] = [];
    const { rerender } = render(<FilesExplorer computers={[main(gatewayProvider(homePath))]} />);
    expect(screen.queryByRole("button", { name: "Organization drives" })).toBeNull();
    rerender(<FilesExplorer computers={[main(gatewayProvider(homePath))]} onOpenOrganizationDrives={() => opened.push("drives")} />);
    fireEvent.click(screen.getByRole("button", { name: "Organization drives" }));
    expect(opened).toEqual(["drives"]);
  });

  it("says files aren't available on an SSH-only computer instead of showing an empty listing", async () => {
    render(<FilesExplorer computers={[{ id: "ssh:build", name: "build-server", kind: "ssh", status: "online", provider: null }]} />);
    expect(await screen.findByText("Files aren't available on this computer yet")).toBeTruthy();
    expect(screen.queryByText("This folder is empty")).toBeNull();
  });

  it("keeps the last rows of a computer that went offline, dimmed, with Reconnect", async () => {
    const provider = gatewayProvider(homePath);
    const reconnected: string[] = [];
    const { rerender } = render(<FilesExplorer computers={[main(provider)]} onReconnect={(computer) => reconnected.push(computer.id)} />);
    await waitFor(async () => expect(await rows()).toEqual(["docs", "readme.md"]));
    rerender(<FilesExplorer computers={[main(provider, "offline")]} onReconnect={(computer) => reconnected.push(computer.id)} />);
    await waitFor(() => expect(document.querySelector("[data-files-offline]")).toBeTruthy());
    expect(await rows()).toEqual(["docs", "readme.md"]);
    expect(screen.getByText(/Main computer is offline/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(reconnected).toEqual(["computer:main"]);
  });

  it("shows an empty state for an empty folder, never a blank list", async () => {
    mkdirSync(join(homePath, "empty"));
    render(<FilesExplorer computers={[main(gatewayProvider(homePath))]} initialLocation={{ computerId: "computer:main", path: "empty" }} />);
    expect(await screen.findByText("This folder is empty")).toBeTruthy();
  });

  it("never flashes the skeleton before 150 ms", async () => {
    let release: (() => void) | null = null;
    const slow: FilesProvider = {
      list: () => new Promise((resolve) => { release = () => resolve({ path: "", entries: [], nextCursor: null }); }),
    };
    render(<FilesExplorer computers={[main(slow)]} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(screen.queryByLabelText("Loading files")).toBeNull();
    // After the 150 ms delay the skeleton shows (waited for, since timers run late on a loaded machine).
    expect(await screen.findByLabelText("Loading files", undefined, { timeout: 2000 })).toBeTruthy();
    await act(async () => { release?.(); });
  });

  it("pages a 10k-row folder from the gateway and renders at most 60 rows", async () => {
    render(<FilesExplorer computers={[main(gatewayProvider(bigHome))]} initialLocation={{ computerId: "computer:main", path: "many" }} />);
    await waitFor(() => expect(screen.getByRole("grid", { name: "Files" }).getAttribute("aria-rowcount")).toBe("10000"), { timeout: 15_000 });
    expect(document.querySelectorAll("[data-file-row]").length).toBeLessThanOrEqual(60);
    expect(document.querySelectorAll("[data-file-row]").length).toBeGreaterThan(0);
  }, 30_000);

  it("selects with click, ⌘-click and Shift-click, and moves with the arrow keys", async () => {
    writeFileSync(join(homePath, "a.txt"), "a");
    render(<FilesExplorer computers={[main(gatewayProvider(homePath))]} />);
    await waitFor(async () => expect(await rows()).toEqual(["docs", "a.txt", "readme.md"]));
    const row = (name: string) => document.querySelector(`[data-file-row='${name}']`)!;
    fireEvent.click(row("docs"));
    fireEvent.click(row("readme.md"), { shiftKey: true });
    expect(document.querySelectorAll("[aria-selected='true']")).toHaveLength(3);
    fireEvent.click(row("a.txt"), { metaKey: true });
    expect([...document.querySelectorAll("[aria-selected='true']")].map((node) => node.getAttribute("data-file-row"))).toEqual(["docs", "readme.md"]);
    fireEvent.click(row("docs"));
    fireEvent.keyDown(document.querySelector("[data-files-scroll]")!, { key: "ArrowDown" });
    expect([...document.querySelectorAll("[aria-selected='true']")].map((node) => node.getAttribute("data-file-row"))).toEqual(["a.txt"]);
  });

  it("opens files with ⌘-Down and leaves ⌘-Up to the parent-folder shortcut", async () => {
    const opened: string[] = [];
    render(<FilesExplorer computers={[main(gatewayProvider(homePath))]} initialLocation={{ computerId: "computer:main", path: "docs" }} onOpenFile={(_computer, path) => opened.push(path)} />);
    await waitFor(async () => expect(await rows()).toEqual(["notes.md"]));
    fireEvent.click(document.querySelector("[data-file-row='notes.md']")!);
    fireEvent.keyDown(document.querySelector("[data-files-scroll]")!, { key: "ArrowDown", metaKey: true });
    expect(opened).toEqual(["docs/notes.md"]);
    fireEvent.keyDown(document.querySelector("[data-files-scroll]")!, { key: "ArrowUp", metaKey: true });
    await waitFor(async () => expect(await rows()).toEqual(["docs", "readme.md"]));
  });

  it("navigates once to each folder another surface asks for", async () => {
    const provider = gatewayProvider(homePath);
    const { rerender } = render(<FilesExplorer computers={[main(provider)]} request={null} />);
    await waitFor(async () => expect(await rows()).toEqual(["docs", "readme.md"]));
    const request = { location: { computerId: "computer:main", path: "docs" } };
    rerender(<FilesExplorer computers={[main(provider)]} request={request} />);
    await waitFor(async () => expect(await rows()).toEqual(["notes.md"]));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(async () => expect(await rows()).toEqual(["docs", "readme.md"]));
    // The same request does not pull the window back.
    rerender(<FilesExplorer computers={[main(provider)]} request={request} />);
    expect(await rows()).toEqual(["docs", "readme.md"]);
  });

  it("never shows one account's cached listing to the next account", async () => {
    setFilesListingScope("account-a");
    render(<FilesExplorer computers={[main(gatewayProvider(homePath))]} />);
    await waitFor(async () => expect(await rows()).toEqual(["docs", "readme.md"]));
    expect(cachedFilesListing("computer:main", "")).not.toBeNull();
    setFilesListingScope("account-b");
    expect(cachedFilesListing("computer:main", "")).toBeNull();
  });
});

describe("WS-9 list cursors", () => {
  it("stay under the 512-character limit for a long folder path", () => {
    const path = Array.from({ length: 40 }, (_, index) => `folder-${index}`).join("/").padEnd(400, "x");
    const cursor = encodeFilesListCursor(path, 10_000_000, "0123456789abcdef");
    expect(FilesListQuerySchema.safeParse({ path, cursor }).success).toBe(true);
  });
});
