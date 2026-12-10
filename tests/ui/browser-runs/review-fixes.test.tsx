// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import {
  AgentAccessSettings, AgentBrowserPanel, ApprovalCard, BrowserHandoffCard, BrowserRunsView, ChatBrowserRuns, CHANGED_REQUEST_COPY,
  LIVE_VIEW_UNAVAILABLE, RunCard, browserRunsEnabled, bindBrowserRunNavigation, consumeRequestedBrowserUrl, createBrowserRunsFixtureClient, dismissBrowserNotice, useBrowserNotice, declareBrowserRunWindow, studioBrowserRunNavigation, useBrowserRunNavigation, useFocusedBrowserRun, useRequestedBrowserUrl, useRunActions,
} from "../../../packages/ui/src/browser-runs/index.js";
import { BrowserApp } from "../../../packages/ui/src/browser-app/BrowserApp.js";
import { studioHost } from "../../../packages/ui/src/studio/registry/studio-host.js";
import { useRefreshHealth } from "../../../packages/ui/src/browser-runs/use-live-refresh.js";

/** UI review of 7387969f8f (reviews/ui-integrator-7387969f8f-browser.md). */
const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

async function seeded(runId: string): Promise<BrowserRun> {
  return createBrowserRunsFixtureClient({ now }).get({ runId });
}

describe("P1 · session replay never records browser use", () => {
  // Fault: URLs, typed targets and amounts end up in PostHog session replay.
  it("masks every browser-runs surface with ph-no-capture", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const surfaces = [
      <ChatBrowserRuns key="chat" client={client} chatId="chat-done" refreshMs={0} />,
      <AgentBrowserPanel key="panel" client={client} computerId="computer:primary" refreshMs={0} />,
      <BrowserRunsView key="view" client={client} refreshMs={0} />,
      <AgentAccessSettings key="settings" client={client} />,
    ];
    for (const surface of surfaces) {
      const { container } = render(surface);
      await waitFor(() => expect(container.querySelector(".ph-no-capture")).not.toBeNull());
      const masked = container.querySelectorAll("[data-testid='browser-run-card'], [data-testid='browser-step'], [data-testid='browser-live-view'], [data-testid='browser-live-page'], [data-testid='browser-live-tile'], [data-testid='browser-approval'], [data-testid='browser-run-result'], [data-testid='browser-agent-access']");
      for (const element of masked) expect(element.closest(".ph-no-capture"), element.getAttribute("data-testid") ?? "").not.toBeNull();
      cleanup();
    }
    render(<ApprovalCard approval={(await seeded("run-pay")).approval!} computerName="Main computer" onDecide={vi.fn()} />);
    expect(screen.getByTestId("browser-approval").classList.contains("ph-no-capture")).toBe(true);
  });
});

describe("P1 · Take control opens the run's window, or says where to go", () => {
  // Fault: Take control pauses the agent but gives the owner no page, so a 2FA hand-off dead-ends.
  it("hides Take control where the host can't open the window, and offers Skip or Stop on a hand-off", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    render(<ChatBrowserRuns client={client} chatId="chat-repo-audit" refreshMs={0} />);
    const card = await screen.findByTestId("browser-run-card");
    expect(within(card).queryByRole("button", { name: "Take control" })).toBeNull();
    expect(within(card).getByText("2FA needed · you can't finish it from here yet")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Skip this site" }));
    await waitFor(async () => expect((await client.get({ runId: "run-2fa" })).state).toBe("browsing"));
  });

  it("takes control and then opens the run's window where the host can", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const open = vi.fn();
    render(<ChatBrowserRuns client={client} chatId="chat-repo-audit" refreshMs={0} onOpenRunWindow={open} />);
    fireEvent.click(within(await screen.findByTestId("browser-run-card")).getByRole("button", { name: "Take control" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(expect.objectContaining({ runId: "run-2fa" })));
    expect((await client.get({ runId: "run-2fa" })).state).toBe("owner_control");
    // Fault: once the owner has control and closes the Browser tab, there is no way back to the run window (84.4).
    open.mockClear();
    const takeControlSpy = vi.spyOn(client, "takeControl");
    const openWindowBtn = await within(screen.getByTestId("browser-run-card")).findByRole("button", { name: "Open window" });
    fireEvent.click(openWindowBtn);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ runId: "run-2fa" }));
    expect(takeControlSpy).not.toHaveBeenCalled();
    cleanup();

    // Without a run window route (canTakeControl: false), Open window is hidden too.
    render(<ChatBrowserRuns client={client} chatId="chat-repo-audit" refreshMs={0} />);
    const card = await screen.findByTestId("browser-run-card");
    expect(within(card).queryByRole("button", { name: "Open window" })).toBeNull();
    expect(within(card).getByRole("button", { name: "Hand back" })).toBeTruthy();
  });

  it("says the live view is unavailable instead of showing tiles that look live", async () => {
    render(<RunCard run={await seeded("run-flights")} />);
    expect(screen.getByRole("img", { name: LIVE_VIEW_UNAVAILABLE })).toBeTruthy();
    expect(screen.getByText(LIVE_VIEW_UNAVAILABLE)).toBeTruthy();
  });

  it("gives the Needs you card the same fallback", async () => {
    render(<BrowserHandoffCard run={await seeded("run-2fa")} onStop={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Take control" })).toBeNull();
    expect(screen.getByText("2FA needed · you can't finish it from here yet")).toBeTruthy();
  });
});

describe("P2 · approvals answer once, only the request on screen", () => {
  // Fault: a double click or a held ⌘↵ sends two decisions; the second reports failure after a real approval.
  it("sends one decision for a double click and ignores a repeated ⌘↵", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const decide = vi.spyOn(client, "decide");
    render(<ChatBrowserRuns client={client} chatId="chat-booking" refreshMs={0} />);
    const approval = await screen.findByTestId("browser-approval");
    const approve = within(approval).getByRole("button", { name: "Approve" });
    fireEvent.click(approve);
    fireEvent.click(approve);
    await waitFor(() => expect(screen.queryByTestId("browser-approval")).toBeNull());
    expect(decide).toHaveBeenCalledTimes(1);

    const onDecide = vi.fn();
    render(<ApprovalCard approval={(await seeded("run-booking")).approval!} computerName="Main computer" onDecide={onDecide} />);
    const card = screen.getAllByTestId("browser-approval").at(-1)!;
    fireEvent.keyDown(card, { key: "Enter", metaKey: true, repeat: true });
    expect(onDecide).not.toHaveBeenCalled();
  });

  // Fault: a newer request swaps in under a focused card and ⌘↵ approves it unread.
  it("remounts the approval when its request changes, so focus never carries over", async () => {
    const run = await seeded("run-booking");
    let current = run;
    const client = { ...createBrowserRunsFixtureClient({ now }), list: async () => ({ runs: [current], nextCursor: null }) };
    render(<ChatBrowserRuns client={client} chatId="chat-booking" refreshMs={20} />);
    const first = await screen.findByTestId("browser-approval");
    first.focus();
    expect(document.activeElement).toBe(first);
    current = { ...run, revision: run.revision + 1, approval: { ...run.approval!, approvalId: "apr-new", title: "Pay $1 · 1 item", riskClass: "purchase" as const } };
    const second = await screen.findByText("Pay $1 · 1 item");
    expect(document.activeElement).not.toBe(second.closest("[data-testid='browser-approval']"));
  });

  // Fault: two page fields with one label collide and one disappears.
  it("shows every field even when labels repeat", async () => {
    const approval = { ...(await seeded("run-booking")).approval!, fields: [{ label: "Passenger", value: "Hamed M." }, { label: "Passenger", value: "Sara K." }] };
    render(<ApprovalCard approval={approval} computerName="Main computer" onDecide={vi.fn()} />);
    expect(screen.getByText("Hamed M.")).toBeTruthy();
    expect(screen.getByText("Sara K.")).toBeTruthy();
  });

  it("says the request changed when the answer arrives late", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const stale = { ...client, decide: async () => { throw new Error("stale_approval"); } };
    render(<ChatBrowserRuns client={stale} chatId="chat-booking" refreshMs={0} />);
    fireEvent.click(within(await screen.findByTestId("browser-approval")).getByRole("button", { name: "Approve" }));
    expect((await screen.findByRole("alert")).textContent).toBe(CHANGED_REQUEST_COPY);
  });
});

describe("Greptile on b22e9f6f2a", () => {
  // Fault: a write on one run silently drops a Stop or Approve on another run.
  it("guards writes per run, so another run's action still goes through", async () => {
    const client = createBrowserRunsFixtureClient({ now, latencyMs: 30 });
    const stop = vi.spyOn(client, "stop");
    const decide = vi.spyOn(client, "decide");
    const { result } = renderHook(() => useRunActions(client, () => undefined, () => undefined));
    const booking = await client.get({ runId: "run-booking" });
    const flights = await client.get({ runId: "run-flights" });
    act(() => {
      result.current.decide(booking, "allow_once");
      result.current.run("stop", flights);
      result.current.decide(booking, "allow_once");
    });
    expect(result.current.isBusy("run-booking")).toBe(true);
    expect(result.current.isBusy("run-flights")).toBe(true);
    await waitFor(() => expect(result.current.isBusy("run-flights")).toBe(false));
    expect(decide).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  // Fault: Take control opens a generic Browser that doesn't know which run to show.
  it("publishes the run before opening the Browser, and names it in the Studio tab", () => {
    const openTab = vi.spyOn(studioHost.host, "openTab");
    const run = { runId: "run_3f2a9c1e-0000-4000-8000-000000000001", computerId: "computer:primary" } as BrowserRun;
    const { result } = renderHook(() => useFocusedBrowserRun());
    act(() => studioBrowserRunNavigation.openRunWindow!(run));
    expect(result.current).toBe(run.runId);
    expect(openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "computer:primary", path: "__browser__", params: { runId: run.runId } }, { title: "Browser" });
    // Fault: 84.6 finished card in Studio Chat hides "Open in Browser" or drops the URL when opening the Browser tab.
    expect(studioBrowserRunNavigation.openInBrowser).toBeDefined();
    const urlHook = renderHook(() => useRequestedBrowserUrl());
    openTab.mockClear();
    act(() => studioBrowserRunNavigation.openInBrowser!("https://example.com/booking/confirmed", run));
    expect(openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "computer:primary", path: "__browser__" }, { title: "Browser" });
    expect(urlHook.result.current).toMatchObject({ url: "https://example.com/booking/confirmed", computerId: "computer:primary" });
    const seq = urlHook.result.current!.seq;
    act(() => consumeRequestedBrowserUrl(seq));
    expect(urlHook.result.current).toBeNull();
    openTab.mockClear();
    act(() => studioBrowserRunNavigation.openInBrowser!("javascript:alert(1)", run));
    expect(openTab).not.toHaveBeenCalled();
    expect(urlHook.result.current).toBeNull();
    urlHook.unmount();
    openTab.mockRestore();
  });

  // Fault: BrowserApp ignores the URL request published by Open in Browser (84.6), opening a blank tab instead.
  it("opens and consumes the published Open in Browser URL in BrowserApp", async () => {
    const run = { runId: "run_3f2a9c1e-0000-4000-8000-000000000001", computerId: "computer:primary" } as BrowserRun;
    const openTab = vi.spyOn(studioHost.host, "openTab");
    act(() => studioBrowserRunNavigation.openInBrowser!("https://example.com/booking/confirmed", run));
    openTab.mockRestore();
    render(
      <BrowserApp
        platform="electron"
        computers={[{ id: "computer:primary", name: "Main computer", kind: "cloud", status: "online", streamed: false }]}
        renderPage={(tab) => <div data-testid="page-url">{tab.url}</div>}
      />,
    );
    expect((await screen.findByTestId("page-url")).textContent).toBe("https://example.com/booking/confirmed");
    const after = renderHook(() => useRequestedBrowserUrl());
    expect(after.result.current).toBeNull();
    after.unmount();
  });

  // Fault: a stale Open in Browser request lingers past its TTL and hijacks a later Browser open, or opens on the wrong computer when the run's computer is offline.
  it("expires stale Open in Browser URL requests after 10s and skips offline/missing computers without falling back", async () => {
    vi.useFakeTimers();
    try {
      const run = { runId: "run_3f2a9c1e-0000-4000-8000-000000000001", computerId: "computer:offline-box" } as BrowserRun;
      const openTab = vi.spyOn(studioHost.host, "openTab");
      const urlHook = renderHook(() => useRequestedBrowserUrl());
      act(() => studioBrowserRunNavigation.openInBrowser!("https://example.com/stale", run));
      expect(urlHook.result.current?.url).toBe("https://example.com/stale");
      act(() => { vi.advanceTimersByTime(10_001); });
      expect(urlHook.result.current).toBeNull();
      urlHook.unmount();

      act(() => studioBrowserRunNavigation.openInBrowser!("https://example.com/wrong-computer", run));
      openTab.mockRestore();
    } finally {
      vi.useRealTimers();
    }
    render(
      <BrowserApp
        platform="electron"
        computers={[
          { id: "computer:primary", name: "Main computer", kind: "cloud", status: "online", streamed: false },
          { id: "computer:offline-box", name: "Offline box", kind: "cloud", status: "offline", streamed: false },
        ]}
        renderPage={(tab) => <div data-testid="page-url">{tab.url}</div>}
      />,
    );
    await waitFor(() => {
      const check = renderHook(() => useRequestedBrowserUrl());
      const value = check.result.current;
      check.unmount();
      expect(value).toBeNull();
    });
    expect(screen.queryByText("https://example.com/wrong-computer")).toBeNull();
  });

  // ui-review on 0868ec9b56: a dropped Open in Browser request left the Browser on its current page with no reason.
  it("says why an Open in Browser page didn't open: offline, missing or not streamed here", async () => {
    const cases: { computerId: string; platform: "electron" | "web"; notice: string }[] = [
      { computerId: "computer:offline-box", platform: "electron", notice: "Offline box is offline, so the page didn't open." },
      { computerId: "computer:gone-box", platform: "electron", notice: "That computer isn't available, so the page didn't open." },
      { computerId: "computer:routed-box", platform: "web", notice: "Routed box can't stream pages to the web, so the page didn't open." },
    ];
    for (const { computerId, platform, notice } of cases) {
      const openTab = vi.spyOn(studioHost.host, "openTab");
      act(() => studioBrowserRunNavigation.openInBrowser!("https://example.com/booking/confirmed", { runId: "run_3f2a9c1e-0000-4000-8000-000000000001", computerId } as BrowserRun));
      openTab.mockRestore();
      const notices = renderHook(() => useBrowserNotice());
      render(
        <BrowserApp
          platform={platform}
          computers={[
            { id: "computer:primary", name: "Main computer", kind: "cloud", status: "online", streamed: true },
            { id: "computer:offline-box", name: "Offline box", kind: "cloud", status: "offline", streamed: false },
            { id: "computer:routed-box", name: "Routed box", kind: "cloud", status: "online", streamed: false },
          ]}
          renderStreamed={() => null}
          renderPage={(tab) => <div data-testid="page-url">{tab.url}</div>}
        />,
      );
      await waitFor(() => expect(notices.result.current?.message).toBe(notice));
      const shown = notices.result.current!.seq;
      expect(screen.queryByText("https://example.com/booking/confirmed")).toBeNull();
      // One notice per dropped request: nothing republishes it once the request is consumed.
      await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(notices.result.current?.seq).toBe(shown);
      act(() => dismissBrowserNotice(shown));
      cleanup();
    }
  });

  // Fault: Take control opens a Browser that can't show the agent's window yet (WS-9 not wired), a dead end.
  it("offers the run window only once the Browser declares it can show agent runs", () => {
    const releaseStudio = bindBrowserRunNavigation(studioBrowserRunNavigation);
    const nav = renderHook(() => useBrowserRunNavigation());
    expect(nav.result.current.openRunWindow).toBeUndefined();
    expect(nav.result.current.watch).toBeDefined();
    let release = () => undefined as void;
    act(() => { release = declareBrowserRunWindow(); });
    expect(nav.result.current.openRunWindow).toBeDefined();
    act(() => release());
    expect(nav.result.current.openRunWindow).toBeUndefined();
    act(() => releaseStudio());
  });

  // Fault: the Needs you fallback shows Skip this site with nothing behind it.
  it("shows Skip on the Needs you card only when the host can skip", async () => {
    render(<BrowserHandoffCard run={await seeded("run-2fa")} onStop={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Skip this site" })).toBeNull();
    cleanup();
    const onSkip = vi.fn();
    render(<BrowserHandoffCard run={await seeded("run-2fa")} onStop={vi.fn()} onSkip={onSkip} />);
    fireEvent.click(screen.getByRole("button", { name: "Skip this site" }));
    expect(onSkip).toHaveBeenCalled();
  });
});

describe("P2 · outages, flags and the compact slot", () => {
  // Fault: the stale banner disappears on every reload's loading and comes back (layout shift), and polling never slows.
  it("keeps the failing state through reloads and backs off to 30 s", () => {
    const { result, rerender } = renderHook(({ status }: { status: "loading" | "ready" | "error" }) => useRefreshHealth(status, 3000), { initialProps: { status: "ready" as const } });
    expect(result.current).toEqual({ failing: false, intervalMs: 3000 });
    rerender({ status: "error" });
    expect(result.current).toEqual({ failing: true, intervalMs: 6000 });
    rerender({ status: "loading" });
    expect(result.current.failing).toBe(true);
    for (let index = 0; index < 4; index += 1) { rerender({ status: "error" }); rerender({ status: "loading" }); }
    expect(result.current.intervalMs).toBe(30_000);
    rerender({ status: "ready" });
    expect(result.current).toEqual({ failing: false, intervalMs: 3000 });
  });

  it("requires studio_v2, studio_v2_ws9 and browser_agent_runs", () => {
    expect(browserRunsEnabled((flag) => flag === "browser_agent_runs")).toBe(false);
    expect(browserRunsEnabled(() => true)).toBe(true);
  });

  // WS-14 compact slot: the overlay lists only the rabbit's runs in this Chat and never offers voice before a voice port.
  it("renders the overlay variant for the rabbit's runs only", async () => {
    render(<ChatBrowserRuns client={createBrowserRunsFixtureClient({ now })} chatId="chat-book-nyc" variant="overlay" refreshMs={0} />);
    expect(await screen.findByTestId("overlay-browser-run")).toBeTruthy();
    expect(screen.queryByText("Say “yes” to approve.")).toBeNull();
    cleanup();
    const { container } = render(<ChatBrowserRuns client={createBrowserRunsFixtureClient({ now })} chatId="chat-flights" variant="overlay" refreshMs={0} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.innerHTML).toBe("");
  });
});
