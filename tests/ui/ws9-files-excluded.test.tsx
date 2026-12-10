// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { createFilesRootPolicy, registerFilesRootPolicy } from "../../packages/gateway/src/files-root.js";
import { FilesExplorer, FilesProviderError, clearFilesListingCacheForTests, createGatewayFilesProvider, type FilesComputer } from "../../packages/ui/src/files";

/** D9 (t1jb): a folder This computer's Files leaves out says so, never "isn't there anymore". */
let home = "";
let release = () => undefined as void;
let computer: FilesComputer;

beforeEach(() => {
  clearFilesListingCacheForTests();
  home = realpathSync(mkdtempSync(join(tmpdir(), "ws9-files-excluded-")));
  mkdirSync(join(home, ".aws"), { recursive: true });
  mkdirSync(join(home, "matrix-home"), { recursive: true });
  writeFileSync(join(home, ".aws/credentials"), "KEY");
  release = registerFilesRootPolicy(createFilesRootPolicy({ matrixHome: join(home, "matrix-home"), env: { MATRIX_FILES_ROOT: home }, platform: "linux" }));
  const app = new Hono();
  registerFileRoutes(app, { homePath: home });
  computer = {
    id: "local", name: "This computer", kind: "this_mac", status: "online",
    provider: createGatewayFilesProvider("http://this-computer.invalid", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: init?.body });
    }) as typeof fetch),
  };
});
afterEach(() => { cleanup(); release(); rmSync(home, { recursive: true, force: true }); });

describe("Files › excluded folders", () => {
  it("reports an excluded folder as excluded", async () => {
    await expect(computer.provider!.list(".aws")).rejects.toMatchObject({ code: "excluded" });
    await expect(computer.provider!.list(".aws")).rejects.toBeInstanceOf(FilesProviderError);
  });

  it("says Files doesn't show the folder, not that it's gone", async () => {
    render(<FilesExplorer computers={[computer]} request={{ location: { computerId: "local", path: ".aws" } }} />);
    expect(await screen.findByText("Files doesn't show this folder")).toBeTruthy();
    expect(screen.queryByText("This folder isn't there anymore")).toBeNull();
  });
});
