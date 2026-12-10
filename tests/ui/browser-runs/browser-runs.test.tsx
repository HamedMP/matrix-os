// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import {
  AgentBrowserPanel, BrowserRunStepsAside, BrowserRunsGroups, BrowserRunsSurface, BrowserRunsView, ControlBar, controlBarCopy, bindBrowserRunsClient, focusBrowserRun, createBrowserRunsFixtureClient, followedRun, formatRunDuration, groupRunsByComputer,
  LiveTile, normalizeBrowserComputerId, runActionWeight, runCardCopy, runWorkDisclosure, useBrowserRunsCount,
} from "../../../packages/ui/src/browser-runs/index.js";
import { ShellLayout } from "../../../packages/ui/src/studio/shell/ShellLayout.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

async function seeded(): Promise<Record<string, BrowserRun>> {
  const { runs } = await createBrowserRunsFixtureClient({ now }).list({ limit: 100 });
  return Object.fromEntries(runs.map((run) => [run.runId, run]));
}

describe("run card copy (browser-use §States, Figma 84.0)", () => {
  it("gives every state a text pill and only the actions that state allows", async () => {
    const byId = await seeded();
    expect(runCardCopy(byId["run-flights"]!)).toMatchObject({ pill: "Browsing", actions: ["watch", "take_control", "stop"], live: true, attention: false });
    expect(runCardCopy(byId["run-booking"]!)).toMatchObject({ pill: "Needs your approval", line: "Submit booking form · united.com", actions: ["review", "stop"], attention: true });
    expect(runCardCopy(byId["run-2fa"]!)).toMatchObject({ pill: "Verification needed", actions: ["take_control", "stop"], attention: true });
    expect(runCardCopy(byId["run-queued"]!)).toMatchObject({ pill: "Waiting for a browser", line: "2/2 windows busy · queued next", live: false });
    expect(runCardCopy(byId["run-done"]!)).toMatchObject({ pill: "Done · 14 steps · 2m 10s", line: "Held United 1528 · $412.30 · until Dec 9, 11:59 pm", actions: ["open", "steps"] });
    expect(runCardCopy(byId["run-failed"]!)).toMatchObject({ pill: "Failed", tone: "failed", line: "Timed out (3 tries) · form not submitted", actions: ["retry", "open"] });
    expect(runCardCopy({ ...byId["run-failed"]!, state: "stopped", reason: "Stopped by you" })).toMatchObject({ pill: "Stopped", tone: "neutral" });
    expect(runCardCopy(byId["run-first"]!)).toMatchObject({ pill: "First browser task", tone: "brand", actions: ["allow", "not_now"], live: false });
    // Fault: a queued run on an offline computer offers nothing to do.
    expect(runCardCopy(byId["run-queued"]!, { computerOnline: false }).actions).toContain("wake");
    // Fault: a finished run still offers Stop.
    expect(runCardCopy(byId["run-done"]!).actions).not.toContain("stop");
  });

  it("weights buttons as Figma does: Take control is dark only on a hand-off", () => {
    expect(runActionWeight("browsing", "watch", 0)).toBe("outline");
    expect(runActionWeight("browsing", "take_control", 1)).toBe("ghost");
    expect(runActionWeight("handoff", "take_control", 0)).toBe("primary");
    expect(runActionWeight("waiting_approval", "review", 0)).toBe("primary");
    expect(runActionWeight("done", "open", 0)).toBe("outline");
    expect(formatRunDuration(41_000)).toBe("41s");
    expect(formatRunDuration(130_000)).toBe("2m 10s");
  });

  // Fault: 84.1/84.6 Chat runs lack Figma's "Working for 41s · 6 steps" / "Worked for 2m 10s · 14 steps" disclosure copy.
  it("formats work disclosure copy for browsing and done runs only", async () => {
    const byId = await seeded();
    const flights = byId["run-flights"]!;
    expect(runWorkDisclosure(flights, Date.parse(flights.startedAt) + 41_000)).toBe("Working for 41s · 6 steps");
    expect(runWorkDisclosure(byId["run-done"]!, Date.parse(now().toISOString()))).toBe("Worked for 2m 10s · 14 steps");
    expect(runWorkDisclosure({ ...flights, stepCount: 1 }, Date.parse(flights.startedAt) + 12_000)).toBe("Working for 12s · 1 step");
    expect(runWorkDisclosure({ ...flights, stepCount: 0 }, Date.parse(flights.startedAt) + 12_000)).toBe("Working for 12s");
    expect(runWorkDisclosure(byId["run-first"]!, Date.parse(now().toISOString()))).toBeNull();
    expect(runWorkDisclosure(byId["run-booking"]!, Date.parse(now().toISOString()))).toBeNull();
  });

  it("writes the control bar for each mode (84.1, 84.2, 84.3, 84.4, 84.5)", async () => {
    const byId = await seeded();
    expect(controlBarCopy(byId["run-flights"]!)).toMatchObject({ mode: "agent", text: "codex browsing · Main computer", primary: "take_control" });
    expect(controlBarCopy(byId["run-flights"]!, true).text).toBe("codex is browsing in this window on Main computer · Agents profile");
    expect(controlBarCopy(byId["run-booking"]!).text).toBe("Waiting for you · submit booking form");
    expect(controlBarCopy(byId["run-pay"]!).text).toBe("Waiting for you · pay $412.30");
    expect(controlBarCopy(byId["run-2fa"]!)).toMatchObject({ mode: "handoff", text: "2FA needed · you only", actions: ["take_control", "stop"] });
    expect(controlBarCopy({ ...byId["run-flights"]!, state: "owner_control" })).toMatchObject({ mode: "you", text: "You have control · codex paused" });
    // Fault: ControlBar shows first-use "Allow / Not now" banner even when stored computer access is already allowed or denied.
    expect(controlBarCopy(byId["run-first"]!, false, true, "unset")).toMatchObject({
      mode: "waiting", actions: ["allow", "not_now"], text: "Let agents use the browser on Main computer?",
    });
    expect(controlBarCopy(byId["run-first"]!, false, true, "allowed")).toMatchObject({
      mode: "queued", actions: ["stop"], primary: null, text: "Waiting for a browser on Main computer",
    });
    expect(controlBarCopy(byId["run-first"]!, false, true, "denied")).toMatchObject({
      mode: "ended", actions: ["stop"], primary: null, text: "Agent access is off on Main computer",
    });
  });

  it("follows a pinned run, else the newest active one, and groups by computer", async () => {
    const runs = Object.values(await seeded());
    expect(followedRun(runs, null)?.runId).toBe("run-flights");
    expect(followedRun(runs, "run-done")?.runId).toBe("run-done");
    expect(followedRun([], null)).toBeNull();
    // Fault: a newer stale first_use run hijacks the panel over active runs when access is already allowed.
    const newerFirst: BrowserRun = { ...runs.find((r) => r.runId === "run-first")!, startedAt: "2026-12-09T10:00:30.000Z" };
    const primaryRuns = [...runs.filter((r) => r.computerId === "computer:primary" && r.runId !== "run-first"), newerFirst];
    expect(followedRun(primaryRuns, null, { accessState: "allowed" })?.runId).toBe("run-flights");
    expect(followedRun(primaryRuns, null, { accessState: "unset" })?.runId).toBe("run-first");
    expect(groupRunsByComputer(runs).map((group) => [group.computerName, group.live.length, group.queued.length])).toEqual([["Main computer", 5, 0], ["build-server", 2, 1]]);
  });
});

describe("Agent browser right panel (84.1, 84.2, 84.5)", () => {
  it("follows the active run: control bar, URL, cursor label and steps; Take control and Hand back", async () => {
    render(<AgentBrowserPanel client={createBrowserRunsFixtureClient({ now })} computerId="computer:primary" refreshMs={0} onOpenRunWindow={() => undefined} />);
    expect(await screen.findByText("Following codex")).toBeTruthy();
    const bar = screen.getByTestId("browser-control-bar");
    expect(within(bar).getByText("codex browsing · Main computer")).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Observe" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("united.com/en/us/fsr/choose-flights")).toBeTruthy();
    expect((await screen.findAllByTestId("browser-step")).length).toBe(6);
    expect(screen.getByText("codex clicks “Select”")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "Take control" }));
    expect(await screen.findByText("You have control · codex paused")).toBeTruthy();
    expect(screen.getByText("Hand back resumes from this page.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hand back" }));
    expect(await screen.findByText("codex browsing · Main computer")).toBeTruthy();
  });

  it("asks only the owner on a 2FA hand-off and hides the page from the agent", async () => {
    render(<AgentBrowserPanel client={createBrowserRunsFixtureClient({ now })} computerId="computer:build-server" refreshMs={0} onOpenRunWindow={() => undefined} />);
    expect(await screen.findByText("2FA needed · you only")).toBeTruthy();
    expect(screen.getByText("Enter 2FA code")).toBeTruthy();
    expect(screen.getByText("Agent paused · hidden page · holds 5 min.")).toBeTruthy();
    const hidden = (await screen.findAllByTestId("browser-step")).find((row) => row.getAttribute("data-state") === "hidden")!;
    expect(within(hidden).getByRole("img", { name: "Hidden: sensitive page" })).toBeTruthy();
    // Fault: the hand-off offers Observe, so the owner thinks the agent can still act.
    expect(screen.queryByRole("button", { name: "Observe" })).toBeNull();
  });

  // Fault: the followed run asks first use (when computer access is unset) but the panel only offers Stop.
  it("offers Allow and Not now when the followed run asks first use and stored access is unset", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const first = await client.get({ runId: "run-first" });
    const primaryAccess = await client.agentAccess.get({ computerId: "computer:primary" });
    let currentAccess = { ...primaryAccess, state: "unset" as const };
    const only = {
      ...client,
      list: async () => ({ runs: [first], nextCursor: null }),
      agentAccess: {
        ...client.agentAccess,
        get: async () => currentAccess,
        set: async (input: Parameters<typeof client.agentAccess.set>[0]) => {
          const updated = await client.agentAccess.set(input);
          currentAccess = { ...updated, state: input.state };
          return currentAccess;
        },
      },
    };
    render(<AgentBrowserPanel client={only} computerId="computer:primary" refreshMs={0} />);
    const bar = await screen.findByTestId("browser-control-bar");
    expect(within(bar).getByText("Let agents use the browser on Main computer?")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "Allow" }));
    await waitFor(async () => expect((await client.agentAccess.get({ computerId: "computer:primary" })).revision).toBe(1));
  });

  // Fault: Agent browser panel shows "Let agents use the browser on Main computer? Allow / Not now" and follows
  // a stale first_use run even when stored Agent access for Main computer is already ON ("allowed").
  it("never shows the first-use Allow banner when stored computer access is already allowed", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const first = await client.get({ runId: "run-first" });
    const flights = await client.get({ runId: "run-flights" });
    const newerFirst: BrowserRun = { ...first, startedAt: "2026-12-09T10:00:30.000Z" };
    // Case A: newer stale first_use alongside a live browsing run -> follows the live browsing run, no first-use prompt.
    const withBoth = { ...client, list: async () => ({ runs: [newerFirst, flights], nextCursor: null }) };
    render(<AgentBrowserPanel client={withBoth} computerId="computer:primary" refreshMs={0} />);
    expect(await screen.findByText("Following codex")).toBeTruthy();
    expect(screen.queryByText(/Let agents use the browser/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    cleanup();

    // Case B: only a stale first_use run exists while stored access is already "allowed" -> no Allow / Not now banner.
    const onlyStale = { ...client, list: async () => ({ runs: [newerFirst], nextCursor: null }) };
    render(<AgentBrowserPanel client={onlyStale} computerId="computer:primary" refreshMs={0} />);
    const bar = await screen.findByTestId("browser-control-bar");
    await waitFor(() => expect(within(bar).getByText("Waiting for a browser on Main computer")).toBeTruthy());
    expect(within(bar).queryByText(/Let agents use the browser/)).toBeNull();
    expect(within(bar).queryByRole("button", { name: "Allow" })).toBeNull();
    expect(within(bar).queryByRole("button", { name: "Not now" })).toBeNull();
  });

  it("shows the empty state when no agent is browsing, and Retry on failure", async () => {
    render(<AgentBrowserPanel client={createBrowserRunsFixtureClient({ scenario: "empty" })} computerId="computer:primary" refreshMs={0} />);
    expect(await screen.findByText("No agent is browsing")).toBeTruthy();
    cleanup();
    render(<AgentBrowserPanel client={createBrowserRunsFixtureClient({ scenario: "error" })} computerId="computer:primary" refreshMs={0} />);
    expect(await screen.findByText("Agent browser unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("Dark (84.17)", () => {
  // Fault: a hard-coded colour stays light when Settings › Appearance is Dark.
  it("styles browser use with Studio tokens only and responsive container queries for narrow panels", () => {
    const css = readFileSync(join(__dirname, "../../../packages/ui/src/browser-runs/browser-runs.css"), "utf8");
    expect(css.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi)).toBeNull();
    expect(css).toContain("var(--studio-surface-raised)");
    // Fault: narrow aside squeezes ApprovalCard values to 0px and clips RunCard titles.
    expect(css).toContain("container-type: inline-size");
    expect(css).toContain("@container");
    // Fault: right-panel ControlBar text wraps onto 4 lines beside Observe / Take control / Stop (84.1/84.17).
    expect(css).toMatch(/\.bu-bar-text\s*\{[^}]*white-space:\s*nowrap/);
    // Fault: at QA's ~385px right-panel width, Observe / Take control / Stop squeeze "codex browsing · Main computer" to "codex browsing · …" (84.1/84.17).
    expect(css).toMatch(/\.bu-bar\s*\{[^}]*container-type:\s*inline-size/);
    expect(css).toMatch(/@container\s+bu-bar\s*\(\s*max-width:\s*460px\s*\)/);
    expect(css).toContain('.bu-bar .st-btn[data-has-icon="true"]:not([data-variant="primary"])');
    expect(css).toMatch(/\.bu-inline-link\s*\{[^}]*padding:\s*0/);
  });

  // Fault: compacting narrow ControlBar buttons drops accessible names/tooltips or hides labels on iconless actions (Allow / Not now).
  it("marks icon actions for narrow ControlBar compaction while preserving accessible names and iconless buttons", async () => {
    const byId = await seeded();
    render(<ControlBar run={byId["run-flights"]!} onAction={() => undefined} />);
    const bar = screen.getByTestId("browser-control-bar");
    const observe = within(bar).getByRole("button", { name: "Observe" });
    const takeControl = within(bar).getByRole("button", { name: "Take control" });
    const stop = within(bar).getByRole("button", { name: "Stop" });
    expect(observe.getAttribute("data-has-icon")).toBe("true");
    expect(observe.getAttribute("title")).toBe("Observe");
    expect(observe.querySelector(".bu-btn-label")?.textContent).toBe("Observe");
    expect(takeControl.getAttribute("data-has-icon")).toBe("true");
    expect(takeControl.getAttribute("data-variant")).toBe("primary");
    expect(stop.getAttribute("data-has-icon")).toBe("true");
    expect(stop.getAttribute("title")).toBe("Stop");
    cleanup();

    render(<ControlBar run={byId["run-first"]!} accessState="unset" onAction={() => undefined} />);
    const firstBar = screen.getByTestId("browser-control-bar");
    expect(within(firstBar).getByRole("button", { name: "Allow" }).getAttribute("data-has-icon")).toBeNull();
    expect(within(firstBar).getByRole("button", { name: "Not now" }).getAttribute("data-has-icon")).toBeNull();
  });
});

describe("Browser tab · you have control (84.4)", () => {
  it("shows the wide control bar and says since when the owner has this window", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const run = await client.get({ runId: "run-flights" });
    const owned = await client.takeControl({ runId: run.runId, baseRevision: run.revision });
    render(<><ControlBar run={owned} wide onAction={() => undefined} /><BrowserRunStepsAside client={client} run={owned} /></>);
    expect(screen.getByText("You have control · codex paused")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hand back" })).toBeTruthy();
    expect(await screen.findByText(/^Control since \d\d:\d\d · this window only$/)).toBeTruthy();
    expect(screen.getByText("Hand back resumes from this page.")).toBeTruthy();
  });
});

describe("Browser runs tiles (84.15)", () => {
  it("groups live tiles by computer with capacity, queues last, and approves from the selected tile", async () => {
    render(<BrowserRunsView client={createBrowserRunsFixtureClient({ now })} refreshMs={0} />);
    const main = await screen.findByRole("region", { name: "Main computer" });
    expect(await within(main).findByText("2 of 2 browser windows · Starter")).toBeTruthy();
    const build = screen.getByRole("region", { name: "build-server" });
    const tiles = within(build).getAllByTestId("browser-live-tile");
    expect(tiles.at(-1)!.getAttribute("data-state")).toBe("queued");
    expect(within(tiles.at(-1)!).getByText("Starts when a window frees")).toBeTruthy();
    expect(screen.getByText("1 browsing · 1 queued")).toBeTruthy();
    expect(screen.getByText("Isolated windows per child · click to watch.")).toBeTruthy();
    const booking = within(main).getAllByTestId("browser-live-tile").find((tile) => tile.getAttribute("data-state") === "waiting_approval")!;
    expect(booking.getAttribute("data-attention")).toBe("true");
    fireEvent.click(booking);
    const approval = await screen.findByTestId("browser-approval");
    fireEvent.click(within(approval).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.getByText("2 browsing · 1 queued")).toBeTruthy());
  });

  // Fault: Watch from Chat opens the tab with nothing selected.
  it("selects the run a Chat Watch asked for", async () => {
    focusBrowserRun("run-booking");
    render(<BrowserRunsView client={createBrowserRunsFixtureClient({ now })} refreshMs={0} />);
    expect(await screen.findByTestId("browser-approval")).toBeTruthy();
    expect(screen.getByTestId("browser-run-card").getAttribute("data-state")).toBe("waiting_approval");
  });

  // Fault: a stale write (revision moved on) silently reverts the screen; the user must be told.
  it("says so when a write fails and keeps the runs on screen", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const run = (await client.list({})).runs.find((r) => r.runId === "run-flights")!;
    await client.takeControl({ runId: run.runId, baseRevision: run.revision });
    const stale = { ...client, list: async () => ({ runs: [run], nextCursor: null }) };
    render(<BrowserRunsView client={stale} refreshMs={0} />);
    fireEvent.click(await screen.findByTestId("browser-live-tile"));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    // A revision that moved on is a changed request, not a lost write.
    expect((await screen.findByRole("alert")).textContent).toBe("This request changed. Check it again.");
    expect(screen.getAllByText("Browsing united.com").length).toBeGreaterThan(0);
  });

  // Fault: failed run tile is labelled "Stopped" instead of "Failed" (84.15).
  it("labels failed tiles Failed and stopped tiles Stopped", async () => {
    const byId = await seeded();
    const failed = byId["run-failed"]!;
    const stopped: BrowserRun = { ...failed, runId: "run-stopped-test", state: "stopped", reason: "Stopped by you" };
    render(<><LiveTile run={failed} onOpen={() => undefined} /><LiveTile run={stopped} onOpen={() => undefined} /></>);
    const tiles = screen.getAllByTestId("browser-live-tile");
    expect(within(tiles[0]!).getByText("Failed")).toBeTruthy();
    expect(within(tiles[0]!).queryByText("Stopped")).toBeNull();
    expect(within(tiles[1]!).getByText("Stopped")).toBeTruthy();
  });

  it("orders embedded computer groups by the Studio sidebar even when queued or remote runs arrive first", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const runs = await seeded();
    const live = runs["run-flights"]!;
    const build = { ...live, runId: "build-live", computerId: "computer:build-server", computerName: "Build server" };
    const qa = { ...live, runId: "qa-live", computerId: "computer:qa", computerName: "QA Laptop" };
    const qaBare = { ...qa, runId: "qa-bare-live", computerId: "qa" };
    const other = { ...live, runId: "other-live", computerId: "computer:other", computerName: "Other computer" };
    const outside = { ...live, runId: "outside-live", computerId: "computer:aux", computerName: "Aux computer" };
    const queued = { ...runs["run-queued"]!, computerId: live.computerId, computerName: live.computerName };
    const access = await client.agentAccess.list();
    const qaAccess = { ...access.computers[0]!, computerId: "qa", windowsInUse: 2, windowCap: 3 };
    const shuffledClient = {
      ...client,
      list: async () => ({ runs: [other, build, outside, qaBare, qa, queued, live], nextCursor: null }),
      agentAccess: { ...client.agentAccess, list: async () => ({ ...access, computers: [...access.computers, qaAccess] }) },
    };
    render(<ShellLayout titlebar={null} rail={null} sidebar={null} statusBar={null} sidebarWidth={260} sidebarCollapsed
      computerOrder={[live.computerId, qa.computerId, build.computerId]}
      main={<BrowserRunsView client={shuffledClient} activeOnly embedded refreshMs={0} />} />);

    const mainGroup = await screen.findByRole("region", { name: "Main computer" });
    expect(screen.getAllByRole("region").map(group => group.getAttribute("aria-label")))
      .toEqual(["Main computer", "QA Laptop", "Build server", "Aux computer", "Other computer"]);
    expect(within(mainGroup).getAllByTestId("browser-live-tile").map(tile => tile.dataset.state))
      .toEqual(["browsing", "queued"]);
    const qaGroup = within(screen.getByRole("region", { name: "QA Laptop" }));
    expect(qaGroup.getAllByTestId("browser-live-tile")).toHaveLength(2);
    expect(await qaGroup.findByText(/2 of 3 browser windows/)).toBeTruthy();
  });

  // Fault: Agents › Running (WS-4) needs the grouped live tiles + footer note without BrowserRunsView's outer SectionPage header.
  it("exports BrowserRunsGroups, embedded BrowserRunsView/Surface, and useBrowserRunsCount for Agents › Running", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const [{ runs }, { computers }] = await Promise.all([client.list({ limit: 100 }), client.agentAccess.list()]);
    const accessById = new Map(computers.map((row) => [row.computerId, row]));
    render(<BrowserRunsGroups runs={runs} accessById={accessById} onSelect={() => undefined} />);
    expect(screen.getByRole("region", { name: "Main computer" })).toBeTruthy();
    expect(screen.getByText("Isolated windows per child · click to watch.")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1, name: "Browser runs" })).toBeNull();
    cleanup();

    render(<BrowserRunsView client={client} embedded refreshMs={0} />);
    expect(await screen.findByRole("region", { name: "Main computer" })).toBeTruthy();
    expect(screen.getByText("Isolated windows per child · click to watch.")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1, name: "Browser runs" })).toBeNull();
    cleanup();

    let unbind = () => undefined as void;
    const countHook = renderHook(() => useBrowserRunsCount(0));
    expect(countHook.result.current).toEqual({ total: 0, active: 0, browsing: 0, queued: 0, needsYou: 0, truncated: false, ready: false });
    act(() => { unbind = bindBrowserRunsClient(client); });
    await waitFor(() => expect(countHook.result.current.ready).toBe(true));
    expect(countHook.result.current.truncated).toBe(false);
    expect(countHook.result.current.total).toBe(runs.length);
    expect(countHook.result.current.browsing).toBe(1);
    expect(countHook.result.current.queued).toBe(1);
    expect(countHook.result.current.active).toBeGreaterThanOrEqual(2);

    // Fault: Agents header selector passes raw runtime slot "primary"; counts and embedded view must normalize to computer:primary and scope the aside.
    expect(normalizeBrowserComputerId("primary")).toBe("computer:primary");
    expect(normalizeBrowserComputerId("computer:build-server")).toBe("computer:build-server");
    expect(normalizeBrowserComputerId("local")).toBe("local");
    expect(normalizeBrowserComputerId("ssh:prod")).toBe("ssh:prod");
    expect(normalizeBrowserComputerId("all")).toBeUndefined();
    const scopedCount = renderHook(() => useBrowserRunsCount({ computerId: "primary", refreshMs: 0 }));
    await waitFor(() => expect(scopedCount.result.current.ready).toBe(true));
    expect(scopedCount.result.current.total).toBe(runs.filter((run) => run.computerId === "computer:primary").length);
    expect(scopedCount.result.current.queued).toBe(0);

    const { rerender } = render(<BrowserRunsSurface embedded computerId="primary" />);
    expect(await screen.findByRole("region", { name: "Main computer" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "build-server" })).toBeNull();
    expect(screen.queryByRole("heading", { level: 1, name: "Browser runs" })).toBeNull();
    // Selecting a run on Main computer opens its aside; switching to build-server scopes the aside away from Main computer.
    const bookingTile = within(screen.getByRole("region", { name: "Main computer" }))
      .getAllByTestId("browser-live-tile")
      .find((tile) => tile.getAttribute("data-state") === "waiting_approval")!;
    fireEvent.click(bookingTile);
    expect(await screen.findByTestId("browser-approval")).toBeTruthy();
    rerender(<BrowserRunsSurface embedded computerId="computer:build-server" />);
    expect(await screen.findByRole("region", { name: "build-server" })).toBeTruthy();
    expect(screen.queryByTestId("browser-approval")).toBeNull();
    // Fault: activeOnly must hide finished runs (e.g. failed) and keep the selected aside scoped to active runs.
    rerender(<BrowserRunsSurface embedded computerId="computer:build-server" activeOnly />);
    expect(await screen.findByRole("region", { name: "build-server" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "build-server" })).queryByText(/Browsed concur\.com/)).toBeNull();
    act(() => unbind());
  });

  // Fault: useBrowserRunsCount ignores nextCursor and reports a capped 100-run page as ready: true.
  it("follows nextCursor for exact counts and marks truncated + ready: false when capped", async () => {
    const baseClient = createBrowserRunsFixtureClient({ now });
    const allRuns = (await baseClient.list({ limit: 100 })).runs;
    const page1 = allRuns.slice(0, 4);
    const page2 = allRuns.slice(4);
    const paginated = {
      ...baseClient,
      list: async (query: { cursor?: string }) => (query.cursor === "p2"
        ? { runs: page2, nextCursor: null }
        : { runs: page1, nextCursor: "p2" }),
    };
    let unbind = () => undefined as void;
    const exact = renderHook(() => useBrowserRunsCount({ refreshMs: 0 }));
    act(() => { unbind = bindBrowserRunsClient(paginated); });
    await waitFor(() => expect(exact.result.current.ready).toBe(true));
    expect(exact.result.current.truncated).toBe(false);
    expect(exact.result.current.total).toBe(allRuns.length);
    expect(exact.result.current.active).toBe(allRuns.filter((r) => !["done", "failed", "stopped", "expired"].includes(r.state)).length);
    act(() => unbind());
    exact.unmount();

    // Still has nextCursor at the page cap: never claim ready: true on a truncated count.
    let pageCalls = 0;
    const endless = {
      ...baseClient,
      list: async () => {
        pageCalls += 1;
        return { runs: page1.slice(0, 1), nextCursor: `cursor-${pageCalls}` };
      },
    };
    const capped = renderHook(() => useBrowserRunsCount({ refreshMs: 0 }));
    act(() => { unbind = bindBrowserRunsClient(endless); });
    await waitFor(() => expect(capped.result.current.truncated).toBe(true));
    expect(capped.result.current.ready).toBe(false);
    expect(capped.result.current.total).toBeGreaterThan(0);
    act(() => unbind());
    capped.unmount();
  });

  // Fault: BrowserRunsView loads only page 1 while useBrowserRunsCount follows nextCursor; an active run on page 2
  // makes the Browsers chip show 1 while the embedded activeOnly grid shows empty.
  it("loads paginated runs in embedded activeOnly BrowserRunsSurface so page-2 active runs match useBrowserRunsCount", async () => {
    const baseClient = createBrowserRunsFixtureClient({ now });
    const allRuns = (await baseClient.list({ limit: 100 })).runs;
    const endedOnPage1 = allRuns.filter((run) => run.state === "done" || run.state === "failed");
    const activeOnPage2 = allRuns.filter((run) => run.state === "browsing");
    expect(endedOnPage1.length).toBeGreaterThan(0);
    expect(activeOnPage2).toHaveLength(1);
    const paginated = {
      ...baseClient,
      list: async (query: { cursor?: string }) => (query.cursor === "p2"
        ? { runs: activeOnPage2, nextCursor: null }
        : { runs: endedOnPage1, nextCursor: "p2" }),
    };
    let unbind = () => undefined as void;
    const countHook = renderHook(() => useBrowserRunsCount({ refreshMs: 0 }));
    act(() => { unbind = bindBrowserRunsClient(paginated); });
    await waitFor(() => expect(countHook.result.current.ready).toBe(true));
    expect(countHook.result.current.active).toBe(1);

    render(<BrowserRunsSurface embedded activeOnly refreshMs={0} />);
    const tiles = await screen.findAllByTestId("browser-live-tile");
    expect(tiles).toHaveLength(1);
    expect(within(tiles[0]!).getByText(/Browsing united\.com/)).toBeTruthy();
    act(() => unbind());
    countHook.unmount();
  });
});
