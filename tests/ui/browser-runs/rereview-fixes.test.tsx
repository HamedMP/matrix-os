// @vitest-environment jsdom
import React from "react";
import { cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import {
  AgentBrowserPanel, ApprovalCard, BrowserHandoffCard, BrowserRunsView, ChatBrowserRuns, createBrowserRunsFixtureClient, registerBrowserRunsStudioWhenEnabled,
  useBrowserRunNavigation, useStudioBrowserRuns,
} from "../../../packages/ui/src/browser-runs/index.js";
import { rightPanelTabs, studioCommands, tabSurfaces } from "../../../packages/ui/src/studio/registry/registries.js";
import { settingsPages } from "../../../packages/ui/src/settings/registry.js";

/** UI re-review of fb929b8023 / 95638588e8 (reviews/ui-integrator-7387969f8f-browser.md, PR #4259 comment). */
const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

async function seeded(runId: string): Promise<BrowserRun> {
  return createBrowserRunsFixtureClient({ now }).get({ runId });
}

describe("P2-A · a hand-off with no way to take over says so", () => {
  // Fault: the copy sends the owner to a Browser that can't show the agent's page.
  it("tells the owner it can't be finished from here and offers Skip and Stop on every surface", async () => {
    render(<ChatBrowserRuns client={createBrowserRunsFixtureClient({ now })} chatId="chat-repo-audit" refreshMs={0} />);
    const card = await screen.findByTestId("browser-run-card");
    expect(within(card).getByText("2FA needed · you can't finish it from here yet")).toBeTruthy();
    expect(within(card).getAllByRole("button").map((button) => button.textContent)).toEqual(["Skip this site", "Stop"]);
    expect(screen.queryByText(/Open the Browser/)).toBeNull();
    cleanup();

    const approval = { ...(await seeded("run-2fa")).approval!, riskClass: "sign_in" as const };
    render(<ApprovalCard approval={approval} computerName="build-server" onDecide={vi.fn()} />);
    expect(screen.getByText("You can't finish this step from here yet. Skip this site or stop the run.")).toBeTruthy();
    cleanup();

    render(<BrowserHandoffCard run={await seeded("run-2fa")} onStop={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.queryByText(/Open the Browser/)).toBeNull();
    // Stop once (in the bar), not twice.
    expect(screen.getAllByRole("button", { name: /^Stop/ })).toHaveLength(1);
  });
});

describe("P2-B · a first-load error stays up through retries", () => {
  // Fault: the error screen turns into a blank loading screen on every backoff retry.
  it("keeps the error visible while retrying, then shows the runs", async () => {
    for (const surface of ["panel", "view"] as const) {
      const client = createBrowserRunsFixtureClient({ now });
      const real = client.list;
      let failing = true;
      // A failing read takes a while (a timeout), so each retry spends time loading.
      const slowFailure = () => new Promise<never>((_, reject) => setTimeout(() => reject(new Error("offline")), 25));
      const flaky = { ...client, list: (input: Parameters<typeof real>[0], options?: Parameters<typeof real>[1]) => (failing ? slowFailure() : real(input, options)) };
      render(surface === "panel"
        ? <AgentBrowserPanel client={flaky} computerId="computer:primary" refreshMs={15} />
        : <BrowserRunsView client={flaky} refreshMs={15} />);
      const title = surface === "panel" ? "Agent browser unavailable" : "Browser runs unavailable";
      expect(await screen.findByText(title)).toBeTruthy();
      for (let tick = 0; tick < 12; tick += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(screen.getByText(title)).toBeTruthy();
      }
      failing = false;
      await waitFor(() => expect(screen.queryByText(title)).toBeNull(), { timeout: 2000 });
      cleanup();
    }
  });
});

describe("P2-C · no route, no link", () => {
  // Fault: Web Mobile shows Watch, Steps and the Settings link that queue for a Studio that isn't there.
  it("offers no navigation until a host binds its routes", () => {
    const { result } = renderHook(() => useBrowserRunNavigation());
    expect(result.current.watch).toBeUndefined();
    expect(result.current.openSettings).toBeUndefined();
    expect(result.current.openRunWindow).toBeUndefined();
  });
});

describe("Greptile on 8c4185c338 · entries live with the renderer, not the Studio view", () => {
  // Fault: Settings › Browser and Electron Chat routes vanish in Web Desktop, Canvas and Electron Desktop.
  it("registers while all three flags are on, from the renderer's flag lookup, whatever view is showing", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    let flags = new Set(["studio_v2", "browser_agent_runs"]);
    const listeners = new Set<() => void>();
    const lookup = {
      isFlagOn: (flag: string) => flags.has(flag),
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    const present = () => [rightPanelTabs.get("agent-browser"), settingsPages.get("browser")].map(Boolean);
    const dispose = registerBrowserRunsStudioWhenEnabled(host, lookup);
    expect(present()).toEqual([false, false]);
    flags = new Set(["studio_v2", "studio_v2_ws9", "browser_agent_runs"]);
    for (const listener of listeners) listener();
    expect(present()).toEqual([true, true]);
    flags = new Set(["studio_v2", "studio_v2_ws9"]);
    for (const listener of listeners) listener();
    expect(present()).toEqual([false, false]);
    dispose();
    expect(listeners.size).toBe(0);
  });
});

describe("P2-D · Studio entries need studio_v2, studio_v2_ws9 and browser_agent_runs", () => {
  const present = () => [rightPanelTabs.get("agent-browser"), tabSurfaces.get("builtin:__browser-runs__"), studioCommands.get("browser-runs.open"), settingsPages.get("browser")]
    .map(Boolean);

  // Fault: with studio_v2_ws9 off, Studio still shows the Agent browser tab, Browser runs, ⌘K and Settings › Browser.
  it("registers every Studio entry only while all three flags are on", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    for (const [flags, expected] of [
      [["studio_v2", "browser_agent_runs"], false], [["studio_v2", "studio_v2_ws9"], false], [["studio_v2", "studio_v2_ws9", "browser_agent_runs"], true],
    ] as const) {
      const on = new Set<string>(flags);
      const dispose = registerBrowserRunsStudioWhenEnabled(host, { isFlagOn: (flag) => on.has(flag), subscribe: () => () => undefined });
      expect(present()).toEqual([expected, expected, expected, expected]);
      dispose();
      expect(present()).toEqual([false, false, false, false]);
    }
  });

  it("binds Studio's routes while the Studio root is mounted", () => {
    const { unmount, result } = renderHook(() => {
      useStudioBrowserRuns();
      return useBrowserRunNavigation();
    });
    expect(result.current.watch).toBeDefined();
    unmount();
    const after = renderHook(() => useBrowserRunNavigation());
    expect(after.result.current.watch).toBeUndefined();
  });
});
