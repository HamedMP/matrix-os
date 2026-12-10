// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";

/**
 * Electron Desktop: This computer's Files computer reads through ONE injected transport (WS-3's main-window
 * 'local-files:request', bearer held in main), so it never fetches loopback from the renderer. No transport
 * (launcher not running) = no provider, offline; Start comes from the host's startComputer('local').
 */
const { bindThisComputerFiles, useThisComputerFilesComputer } = await import("../../desktop/src/renderer/src/features/files/this-computer-files");

let home = "";
afterEach(() => { cleanup(); if (home) rmSync(home, { recursive: true, force: true }); home = ""; });

describe("This computer Files computer", () => {
  it("is listed as not running, with no provider, until a transport is bound", () => {
    const view = renderHook(() => useThisComputerFilesComputer());
    expect(view.result.current.computer).toMatchObject({ id: "local", name: "This computer", kind: "this_mac", status: "offline", provider: null });
    expect(view.result.current.start).toBeNull();
  });

  it("lists This computer's files through the bound transport, and exposes the host's start", async () => {
    home = mkdtempSync(join(tmpdir(), "ws9-this-computer-"));
    mkdirSync(join(home, "projects"), { recursive: true });
    writeFileSync(join(home, "notes.md"), "# Notes\n");
    const gateway = new Hono();
    registerFileRoutes(gateway, { homePath: home });
    const requested: string[] = [];
    const transport = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      requested.push(url.pathname);
      return gateway.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: init?.body });
    }) as typeof fetch;
    const start = vi.fn();
    const view = renderHook(() => useThisComputerFilesComputer());
    let release = () => undefined as void;
    act(() => { release = bindThisComputerFiles({ fetch: transport, start }); });
    const computer = view.result.current.computer;
    expect(computer.status).toBe("online");
    const page = await computer.provider!.list("");
    expect(page.entries.map((entry) => entry.name).sort()).toEqual(["notes.md", "projects"]);
    expect(requested.every((path) => path.startsWith("/api/files/"))).toBe(true);
    view.result.current.start?.();
    expect(start).toHaveBeenCalledTimes(1);
    act(() => release());
    expect(view.result.current.computer.provider).toBeNull();
  });
});
