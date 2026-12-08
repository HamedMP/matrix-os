// @vitest-environment jsdom

import React from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { registerWs9Routes } from "../../packages/gateway/src/server/ws9-routes.js";
import { resetWs9FlagsCacheForTests } from "../../packages/ui/src/desktop/ws9-flags";
import { clearFilesListingCacheForTests } from "../../packages/ui/src/files";
import FilesWorkspace from "../../desktop/src/renderer/src/features/files/FilesWorkspace";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { useRuntimeComputers } from "../../desktop/src/renderer/src/stores/runtime-computers";
import { useFilesNavigation } from "../../desktop/src/renderer/src/stores/files-navigation";
import { AppError } from "../../desktop/src/renderer/src/lib/errors";

/**
 * An ApiClient-shaped client whose GETs reach a real gateway per runtime slot. A session-bound
 * copy (forSession) records its session on every request, as the main process checks it.
 */
const sessionsSeen: Array<{ path: string; session: { runtimeSlot: string; authGeneration: number } | null }> = [];
function apiFor(gateways: Record<string, Hono>, slot = "primary") {
  const make = (target: string, session: { runtimeSlot: string; authGeneration: number } | null = null): Record<string, unknown> => ({
    get: vi.fn(async (path: string) => {
      sessionsSeen.push({ path, session });
      const response = await gateways[target]!.request(path);
      if (!response.ok) throw new AppError("unknown", { httpStatus: response.status });
      return response.json();
    }),
    forRuntime: (next: string) => make(next, session),
    forSession: (next: { runtimeSlot: string; authGeneration: number }) => make(target, next),
    baseUrl: "https://app.matrix-os.com",
  });
  return make(slot);
}

describe("WS-9 Files on Electron Desktop", () => {
  const homes: string[] = [];
  function gateway(flags: string, files: string[]): Hono {
    const home = mkdtempSync(join(tmpdir(), "ws9-native-"));
    homes.push(home);
    mkdirSync(join(home, "docs"));
    for (const file of files) writeFileSync(join(home, file), "x");
    const app = new Hono();
    registerWs9Routes(app, { env: { MATRIX_FLAGS: flags } });
    registerFileRoutes(app, { homePath: home });
    return app;
  }

  beforeEach(() => {
    resetWs9FlagsCacheForTests();
    clearFilesListingCacheForTests();
  });

  afterEach(() => {
    cleanup();
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
    useRuntimeComputers.setState({ computers: [], status: "idle" });
  });

  it("lists every computer but never reads another computer through the active computer's sign-in", async () => {
    const gateways = { primary: gateway("all", ["main.md"]), build: gateway("all", ["build.log"]) };
    useConnection.setState({ api: apiFor(gateways) as never, runtimeSlot: "primary", status: "signed-in" } as never);
    useRuntimeComputers.setState({
      status: "ready",
      refresh: async () => {},
      computers: [
        { handle: "hamed", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/hamed", capabilities: [] },
        { handle: "hamed", runtimeSlot: "build", label: "Additional Computer", availability: "available", kind: "customer", gatewayPath: "/vm/hamed?runtime=build", capabilities: [] },
      ],
    } as never);
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await waitFor(() => expect(document.querySelector("[data-file-row='main.md']")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Additional Computer, online" }));
    // Codex r2 P0: the platform routes by the credential's computer first, so a request "for"
    // build would be answered by primary. Until WS-3 gives each computer its own sign-in (#4193),
    // another computer's files are not read at all.
    expect(await screen.findByText("Switch to this computer to browse its files")).toBeTruthy();
    expect(document.querySelector("[data-file-row='build.log']")).toBeNull();
    expect(document.querySelector("[data-file-row='main.md']")).toBeNull();
    expect(useConnection.getState().runtimeSlot).toBe("primary");
  });

  it("keeps today's Files when the flag is off", async () => {
    const gateways = { primary: gateway("studio_v2", ["main.md"]) };
    useConnection.setState({ api: apiFor(gateways) as never, runtimeSlot: "primary", status: "signed-in" } as never);
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelector("[data-files-explorer]")).toBeNull();
  });

  it("binds every Files request to the computer and sign-in it started under (Codex r3 P0)", async () => {
    // The main process cancels a request whose session no longer matches, so a request queued
    // before a switch can't go out with the next computer's credential.
    sessionsSeen.splice(0);
    const gateways = { primary: gateway("all", ["main.md"]) };
    useConnection.setState({ api: apiFor(gateways) as never, runtimeSlot: "primary", authGeneration: 7, status: "signed-in" } as never);
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await waitFor(() => expect(document.querySelector("[data-ws9-files] [data-file-row='main.md']")).toBeTruthy());
    // Only what the WS-9 explorer sends (today's Files may list once before the flag answer arrives).
    sessionsSeen.splice(0);
    fireEvent.doubleClick(document.querySelector("[data-file-row='docs']")!);
    await waitFor(() => expect(sessionsSeen.some((request) => request.path.includes("path=docs"))).toBe(true));
    const files = sessionsSeen.filter((request) => request.path.startsWith("/api/files/"));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter(({ session }) => session?.runtimeSlot !== "primary" || session.authGeneration !== 7).map(({ path }) => path)).toEqual([]);
  });

  it("keeps Organization Drives links working: today's Files opens the drive (Codex r2 P1)", async () => {
    const gateways = { primary: gateway("all", ["main.md"]) };
    useConnection.setState({ api: apiFor(gateways) as never, runtimeSlot: "primary", status: "signed-in", organizationStatus: "member" } as never);
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await waitFor(() => expect(document.querySelector("[data-file-row='main.md']")).toBeTruthy());
    useFilesNavigation.getState().navigateDrive("8b0f6a52-7f1e-4b7e-9a51-2a1f3c4d5e6f");
    // The shared explorer can't show drives yet, so the drive journey keeps today's Files, which takes the request.
    await waitFor(() => expect(document.querySelector("[data-ws9-files]")).toBeNull());
    await waitFor(() => expect(useFilesNavigation.getState().request).toBeNull());
  });

  it("offers Organization drives in the sidebar to members, opening today's drive view (Codex r3 P1)", async () => {
    const gateways = { primary: gateway("all", ["main.md"]) };
    useConnection.setState({ api: apiFor(gateways) as never, runtimeSlot: "primary", status: "signed-in", organizationStatus: "none" } as never);
    const { unmount } = render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await waitFor(() => expect(document.querySelector("[data-ws9-files] [data-file-row='main.md']")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Organization drives" })).toBeNull();
    unmount();
    useConnection.setState({ organizationStatus: "member" } as never);
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    fireEvent.click(await screen.findByRole("button", { name: "Organization drives" }));
    await waitFor(() => expect(document.querySelector("[data-ws9-files]")).toBeNull());
    expect((await screen.findByRole("tab", { name: "Organization drives" })).getAttribute("aria-selected")).toBe("true");
  });

  it("opens the folder that Open in Files asked for", async () => {
    const gateways = { primary: gateway("all", ["main.md"]) };
    writeFileSync(join(homes[0]!, "docs", "plan.md"), "x");
    useConnection.setState({ api: apiFor(gateways) as never, runtimeSlot: "primary", status: "signed-in" } as never);
    render(<Tooltip.Provider><FilesWorkspace /></Tooltip.Provider>);
    await waitFor(() => expect(document.querySelector("[data-file-row='main.md']")).toBeTruthy());
    useFilesNavigation.getState().navigate("docs");
    await waitFor(() => expect(document.querySelector("[data-file-row='plan.md']")).toBeTruthy());
    expect(useFilesNavigation.getState().request).toBeNull();
  });
});
