// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserRunsFixtureClient } from "../../packages/ui/src/browser-runs/index.js";
import { BrowserRunsView } from "../../packages/ui/src/browser-runs/BrowserRunsView.js";
import { bindBrowserViewConnector } from "../../packages/ui/src/browser-runs/view-connector.js";
import type { BrowserViewSocket } from "../../packages/ui/src/browser-runs/use-live-frame.js";

/**
 * V3: the Browser runs grid shows each live run's screen once a host binds a view connector; queued runs keep
 * their "Starts when a window frees" state and never open a socket.
 */
const sockets: Array<BrowserViewSocket & { runId: string }> = [];
let unbind: (() => void) | null = null;

beforeEach(() => {
  let n = 0;
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => `blob:frame-${++n}`), revokeObjectURL: vi.fn() }));
});
afterEach(() => { cleanup(); unbind?.(); unbind = null; sockets.length = 0; vi.unstubAllGlobals(); });

function liveClient() {
  const client = createBrowserRunsFixtureClient({ latencyMs: 0 });
  return { ...client, openStream: vi.fn(async ({ runId }: { runId: string }) => ({ ticket: `t-${runId}`.padEnd(43, "x"), expiresAt: "2026-12-09T12:01:00.000Z" })) };
}

describe("live tiles", () => {
  it("shows a live run's newest frame on its tile, and opens no socket for queued runs", async () => {
    unbind = bindBrowserViewConnector((runId) => {
      const socket = { runId, binaryType: "blob", onmessage: null, onclose: null, close: vi.fn() } as BrowserViewSocket & { runId: string };
      sockets.push(socket);
      return socket;
    });
    const client = liveClient();
    render(<BrowserRunsView client={client} refreshMs={60_000} />);
    const tiles = await screen.findAllByTestId("browser-live-tile");
    const live = tiles.filter((tile) => ["browsing", "waiting_approval", "handoff", "owner_control"].includes(tile.getAttribute("data-state") ?? ""));
    expect(live.length).toBeGreaterThan(0);
    await vi.waitFor(() => expect(sockets.length).toBe(Math.min(live.length, 6)));
    const runIds = sockets.map((socket) => socket.runId);
    const queued = tiles.filter((tile) => tile.getAttribute("data-state") === "queued");
    expect(queued.every((tile) => !runIds.some((id) => tile.outerHTML.includes(id)))).toBe(true);
    act(() => { sockets[0]!.onmessage?.({ data: new Blob([new Uint8Array([0xff, 0xd8])]) }); });
    await vi.waitFor(() => expect(document.querySelector('img.bu-frame[src="blob:frame-1"]')).not.toBeNull());
  });

  it("connects nothing until a host binds a connector", async () => {
    const client = liveClient();
    render(<BrowserRunsView client={client} refreshMs={60_000} />);
    await screen.findAllByTestId("browser-live-tile");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.openStream).not.toHaveBeenCalled();
  });
});
