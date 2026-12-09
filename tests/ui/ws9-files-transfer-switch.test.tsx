// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { FilesExplorer, clearFilesListingCacheForTests, createGatewayFilesProvider, type FilesComputer } from "../../packages/ui/src/files";

// Detects: the transfer kill switch only hiding the menu while a running copy keeps writing.
describe("WS-9 transfer kill switch during a transfer", () => {
  const homes: string[] = [];
  afterEach(() => {
    cleanup();
    clearFilesListingCacheForTests();
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  function computer(id: string, name: string, files: Record<string, string>): FilesComputer {
    const home = mkdtempSync(join(tmpdir(), "ws9-switch-"));
    homes.push(home);
    for (const [path, content] of Object.entries(files)) writeFileSync(join(home, path), content);
    const app = new Hono();
    registerFileRoutes(app, { homePath: home });
    const provider = createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const body = init?.body instanceof Blob ? await init.body.arrayBuffer() : init?.body;
      return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: body as BodyInit | undefined });
    }) as typeof fetch);
    return { id, name, kind: "cloud", status: "online", provider };
  }

  it("stops a running copy when the switch turns on", async () => {
    const main = computer("computer:a", "Main", { "big.bin": "data" });
    // The source's read never finishes until it's aborted, so the copy stays running.
    main.provider = { ...main.provider!, read: (_path, _max, signal) => new Promise<Blob>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
    }) };
    const build = computer("computer:b", "Build", {});
    const { rerender } = render(<FilesExplorer computers={[main, build]} />);
    const row = await waitFor(() => {
      const element = document.querySelector("[data-file-row='big.bin']");
      if (!element) throw new Error("not yet");
      return element;
    });
    fireEvent.contextMenu(row);
    const copyTo = await screen.findByRole("menuitem", { name: /Copy to/ });
    fireEvent.keyDown(copyTo, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Build" }));
    await waitFor(() => expect(screen.getByText(/Copying/)).toBeTruthy());
    expect(document.querySelector("[data-transfer-result]")).toBeNull();
    rerender(<FilesExplorer computers={[main, build]} transfersDisabled />);
    await waitFor(() => expect(document.querySelector("[data-transfer-result='cancelled']")).toBeTruthy());
  });
});
