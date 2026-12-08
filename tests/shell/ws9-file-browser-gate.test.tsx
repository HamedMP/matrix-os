// @vitest-environment jsdom
import React from "react";
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "user-test", sessionId: "session-test" }) }));
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { registerWs9Routes } from "../../packages/gateway/src/server/ws9-routes.js";
import { resetWs9FlagsCacheForTests } from "../../packages/ui/src/desktop/ws9-flags";

const socket = vi.hoisted(() => ({ connected: true, send: vi.fn(), subscribe: vi.fn(() => () => undefined) }));
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => socket }));

import { FileBrowser } from "../../shell/src/components/file-browser/FileBrowser";

describe("WS-9 Files gate on Web Desktop", () => {
  let homePath: string;

  function serve(flags: string) {
    const app = new Hono();
    registerWs9Routes(app, { env: { MATRIX_FLAGS: flags } });
    registerFileRoutes(app, { homePath });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      return app.request(`${url.pathname}${url.search}`, { method: init?.method });
    }));
  }

  beforeEach(() => {
    resetWs9FlagsCacheForTests();
    homePath = mkdtempSync(join(tmpdir(), "ws9-gate-"));
    writeFileSync(join(homePath, "readme.md"), "# hi");
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    rmSync(homePath, { recursive: true, force: true });
  });

  it("shows the shared multi-computer explorer when studio_v2_ws9 is on", async () => {
    serve("studio_v2,studio_v2_ws9");
    render(<FileBrowser windowId="files-1" />);
    await waitFor(() => expect(document.querySelector("[data-files-explorer='window']")).toBeTruthy());
    expect(await screen.findByRole("button", { name: "Main computer, online" })).toBeTruthy();
    await waitFor(() => expect(document.querySelector("[data-file-row='readme.md']")).toBeTruthy());
  });

  it("keeps today's explorer when the flag is off", async () => {
    serve("studio_v2");
    render(<FileBrowser windowId="files-1" />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelector("[data-files-explorer]")).toBeNull();
  });
});
