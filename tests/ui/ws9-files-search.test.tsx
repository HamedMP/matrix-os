// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import {
  FilesExplorer,
  clearFilesListingCacheForTests,
  createGatewayFilesProvider,
  searchAllComputers,
  type ComputerSearchOutcome,
  type FilesComputer,
  type FilesProvider,
} from "../../packages/ui/src/files";

const homes: string[] = [];

function gateway(files: Record<string, string>, hangSearch = false): FilesProvider {
  const homePath = mkdtempSync(join(tmpdir(), "ws9-search-"));
  homes.push(homePath);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(homePath, name), content);
  const app = new Hono();
  registerFileRoutes(app, { homePath });
  return createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (hangSearch && url.pathname === "/api/files/search") {
      // A computer that never answers; only the caller's signal ends the wait.
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }
    return app.request(`${url.pathname}${url.search}`, { method: init?.method });
  }) as typeof fetch);
}

const computer = (id: string, name: string, provider: FilesProvider | null, status: FilesComputer["status"] = "online"): FilesComputer =>
  ({ id, name, kind: "cloud", status, provider });

afterEach(() => {
  cleanup();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("WS-9 B4 search every computer", () => {
  it("reports the two answering computers and says the hung one timed out", async () => {
    const outcomes: Record<string, ComputerSearchOutcome["status"]> = {};
    const found: string[] = [];
    await searchAllComputers([
      computer("computer:a", "A", gateway({ "plan-a.md": "x" })),
      computer("computer:b", "B", gateway({ "plan-b.md": "x" })),
      computer("computer:c", "C", gateway({ "plan-c.md": "x" }, true)),
    ], "plan", {
      content: false,
      signal: new AbortController().signal,
      timeoutMs: 200,
      onOutcome: (id, outcome) => {
        outcomes[id] = outcome.status;
        if (outcome.status === "searched") found.push(...outcome.result.results.map((result) => result.name));
      },
    });
    expect(outcomes).toEqual({ "computer:a": "searched", "computer:b": "searched", "computer:c": "timed_out" });
    expect(found.sort()).toEqual(["plan-a.md", "plan-b.md"]);
  });

  it("marks offline computers without asking them", async () => {
    const outcomes: Record<string, string> = {};
    await searchAllComputers([computer("computer:a", "A", gateway({}), "offline")], "x", {
      content: false, signal: new AbortController().signal, onOutcome: (id, outcome) => { outcomes[id] = outcome.status; },
    });
    expect(outcomes).toEqual({ "computer:a": "offline" });
  });
});

describe("WS-9 B4 search in the explorer", () => {
  beforeEach(() => clearFilesListingCacheForTests());

  it("says no computers could be searched when none is online", async () => {
    render(<FilesExplorer computers={[computer("computer:a", "A", gateway({ "x.md": "x" }), "offline")]} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search all computers" }), { target: { value: "x" } });
    expect(await screen.findByText("No computers could be searched")).toBeTruthy();
  });

  it("streams results per computer with their source, and opening one goes to its folder", async () => {
    render(<FilesExplorer computers={[
      computer("computer:a", "Main computer", gateway({ "roadmap.md": "# Q1 roadmap" })),
      computer("computer:b", "Build box", gateway({ "roadmap-old.md": "old" })),
    ]} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search all computers" }), { target: { value: "roadmap" } });
    const main = await screen.findByRole("region", { name: "Results on Main computer" });
    const build = await screen.findByRole("region", { name: "Results on Build box" });
    await waitFor(() => expect(within(main).getByText("roadmap.md")).toBeTruthy());
    await waitFor(() => expect(within(build).getByText("roadmap-old.md")).toBeTruthy());
    // Figma 36.4: the source path reads "computer › folder"; a file at the root shows the computer alone.
    expect(build.querySelector("[data-search-result-path]")?.textContent).toBe("Build box");
    fireEvent.click(within(build).getByText("roadmap-old.md"));
    await waitFor(() => expect(document.querySelector("[data-file-row='roadmap-old.md'][aria-selected='true']")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Build box, online" }).hasAttribute("data-active")).toBe(true);
  });
});
