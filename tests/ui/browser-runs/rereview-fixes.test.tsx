// @vitest-environment jsdom
import React from "react";
import { cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import {
  AgentBrowserPanel, ApprovalCard, BrowserHandoffCard, BrowserRunsView, ChatBrowserRuns, createBrowserRunsFixtureClient, useBrowserRunNavigation,
  useStudioBrowserRuns,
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

describe("P2-D · Studio entries need studio_v2, studio_v2_ws9 and browser_agent_runs", () => {
  const present = () => [rightPanelTabs.get("agent-browser"), tabSurfaces.get("builtin:__browser-runs__"), studioCommands.get("browser-runs.open"), settingsPages.get("browser")]
    .map(Boolean);

  // Fault: with studio_v2_ws9 off, Studio still shows the Agent browser tab, Browser runs, ⌘K and Settings › Browser.
  it("registers the Studio entries only while all three flags are on, and binds Studio routes", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    let flags = new Set(["studio_v2", "browser_agent_runs"]);
    const { rerender, unmount, result } = renderHook(() => {
      useStudioBrowserRuns(host, (flag) => flags.has(flag));
      return useBrowserRunNavigation();
    });
    expect(present()).toEqual([false, false, false, false]);
    expect(result.current.watch).toBeDefined();
    flags = new Set(["studio_v2", "studio_v2_ws9"]);
    rerender();
    expect(present()).toEqual([false, false, false, false]);
    flags = new Set(["studio_v2", "studio_v2_ws9", "browser_agent_runs"]);
    rerender();
    expect(present()).toEqual([true, true, true, true]);
    unmount();
    expect(present()).toEqual([false, false, false, false]);
  });
});
