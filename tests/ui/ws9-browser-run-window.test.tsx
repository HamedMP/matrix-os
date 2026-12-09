// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserRunsClient } from "@matrix-os/client";
import { BrowserApp, type BrowserComputer } from "../../packages/ui/src/browser-app";
import { useBrowserTabRuns } from "../../packages/ui/src/browser-app/use-browser-tab-runs";
import { BrowserRunsView } from "../../packages/ui/src/browser-runs/BrowserRunsView";
import { createBrowserRunsFixtureClient, focusBrowserRun, useBrowserRunNavigation } from "../../packages/ui/src/browser-runs";
import { useWebDesktopBrowserRunNavigation } from "../../shell/src/components/browser-runs/use-web-desktop-browser-runs";

/**
 * Section 84 hides Take control until a real host can show the window a run drives
 * (`declareBrowserRunWindow`). WS-9 verifies both ends before exposing it:
 * - Web: the Browser declares while it follows runs, releases on unmount, and follows the named run.
 * - Electron: Take control opens the named run in Browser runs, whose aside is the live owner-control surface.
 */
const now = () => new Date("2026-12-09T10:00:00.000Z");
const main: BrowserComputer = { id: "computer:primary", name: "Main computer", kind: "cloud", status: "online", streamed: true };

afterEach(cleanup);

function navigationProbe() {
  return renderHook(() => useBrowserRunNavigation());
}

describe("Web: the Browser is the run window", () => {
  it("offers Take control only while a Browser that follows runs is mounted, and it opens that Browser on the run", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const run = (await client.list({ limit: 100 })).runs.find((candidate) => candidate.state === "browsing")!;
    // The real Web Desktop / Web Canvas host routes (section-desktop-commands mounts this hook).
    const open = vi.fn();
    const host = renderHook(() => useWebDesktopBrowserRunNavigation(open));
    const probe = navigationProbe();
    expect(probe.result.current.openRunWindow).toBeUndefined();

    const browser = render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <p>stream</p>} browserRunFor={() => ({ run, client })} />);
    await waitFor(() => expect(probe.result.current.openRunWindow).toBeTypeOf("function"));
    act(() => probe.result.current.openRunWindow!(run));
    expect(open).toHaveBeenCalledWith("__browser__", "Browser");

    browser.unmount();
    await waitFor(() => expect(probe.result.current.openRunWindow).toBeUndefined());
    host.unmount();
  });

  it("does not declare a window for a Browser that doesn't follow runs", () => {
    const host = renderHook(() => useWebDesktopBrowserRunNavigation(vi.fn()));
    const probe = navigationProbe();
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <p>stream</p>} />);
    expect(probe.result.current.openRunWindow).toBeUndefined();
    host.unmount();
  });

  it("follows the run Take control named, not just the first live one", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const live = (await client.list({ limit: 100 })).runs.filter((run) => ["browsing", "waiting_approval", "handoff", "owner_control"].includes(run.state));
    expect(live.length).toBeGreaterThan(1);
    const named = live.at(-1)!;
    const { result } = renderHook(() => useBrowserTabRuns(client as BrowserRunsClient, 0));
    await waitFor(() => expect(result.current.runFor(null)).not.toBeNull());
    expect(result.current.runFor(null)!.run.runId).toBe(live[0]!.runId);
    act(() => focusBrowserRun(named.runId));
    expect(result.current.runFor(null)!.run.runId).toBe(named.runId);
  });
});

describe("Electron: Browser runs is the run window", () => {
  it("opens the named run with its live owner-control surface after Take control", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const run = (await client.list({ limit: 100 })).runs.find((candidate) => candidate.runId === "run-flights")!;
    await client.takeControl({ runId: run.runId, baseRevision: run.revision });
    // What studioBrowserRunNavigation.watch does before opening the Browser runs tab.
    act(() => focusBrowserRun(run.runId));
    render(<BrowserRunsView client={client} refreshMs={60_000} />);
    expect(await screen.findByRole("application", { name: "Agent browser, you have control" })).toBeTruthy();
  });
});
