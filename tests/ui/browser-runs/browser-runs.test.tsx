// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import {
  AgentAccessSettings, AgentBrowserPanel, BrowserRunsView, createBrowserRunsFixtureClient, followedRun, groupRunsByComputer, runCardCopy,
} from "../../../packages/ui/src/browser-runs/index.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

describe("run card copy (browser-use §3 state table)", () => {
  const client = createBrowserRunsFixtureClient({ now });

  it("gives every state a text pill and only the actions that state allows", async () => {
    const { runs } = await client.list({});
    const byId = Object.fromEntries(runs.map((run) => [run.runId, run])) as Record<string, BrowserRun>;
    expect(runCardCopy(byId["run-flights"]!)).toMatchObject({ pill: "Browsing", actions: ["watch", "take_control", "stop"] });
    expect(runCardCopy(byId["run-queued"]!).line).toBe("2 of 2 windows busy on build-server");
    expect(runCardCopy(byId["run-done"]!).line).toBe("Done · 4 steps · 2 min");
    // Fault: a queued run on an offline computer offers nothing to do.
    expect(runCardCopy(byId["run-queued"]!, { computerOnline: false }).actions).toContain("wake");
    // Fault: a finished run still offers Stop.
    expect(runCardCopy(byId["run-done"]!).actions).not.toContain("stop");
  });

  it("follows a pinned run, else the newest active one", async () => {
    const { runs } = await client.list({});
    expect(followedRun(runs, null)?.runId).toBe("run-flights");
    expect(followedRun(runs, "run-done")?.runId).toBe("run-done");
    expect(followedRun([], null)).toBeNull();
    expect(groupRunsByComputer(runs).map((group) => [group.computerName, group.live.length, group.queued.length])).toEqual([["Main computer", 3, 0], ["build-server", 0, 1]]);
  });
});

describe("Agent browser right panel (84.1, 84.4)", () => {
  it("shows the active run with its steps, then hands control back and forth", async () => {
    render(<AgentBrowserPanel client={createBrowserRunsFixtureClient({ now })} computerId="computer:primary" />);
    const card = await screen.findByTestId("browser-run-card");
    expect(within(card).getByText("Browsing united.com")).toBeTruthy();
    expect((await screen.findAllByTestId("browser-step")).length).toBe(6);
    fireEvent.click(within(card).getByRole("button", { name: "Take control" }));
    expect(await screen.findByText("You have control")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hand back" }));
    expect(await screen.findByText("Browsing")).toBeTruthy();
  });

  it("shows the empty state when no agent is browsing, and Retry on failure", async () => {
    render(<AgentBrowserPanel client={createBrowserRunsFixtureClient({ scenario: "empty" })} computerId="computer:primary" />);
    expect(await screen.findByText("No agent is browsing")).toBeTruthy();
    cleanup();
    render(<AgentBrowserPanel client={createBrowserRunsFixtureClient({ scenario: "error" })} computerId="computer:primary" />);
    expect(await screen.findByText("Agent browser unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("Browser runs tab (84.15, 84.2)", () => {
  it("groups runs by computer, lists the queue, and resolves an approval", async () => {
    render(<BrowserRunsView client={createBrowserRunsFixtureClient({ now })} />);
    expect(await screen.findByRole("region", { name: "build-server" })).toBeTruthy();
    expect(screen.getByText("1 browsing · 1 queued")).toBeTruthy();
    const approval = screen.getByTestId("browser-approval");
    expect(within(approval).getByRole("button", { name: "Approve for this chat" })).toBeTruthy();
    fireEvent.click(within(approval).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.queryByTestId("browser-approval")).toBeNull());
    expect(screen.getByText("2 browsing · 1 queued")).toBeTruthy();
  });

  // Fault: a stale write (revision moved on) silently reverts the screen; the user must be told.
  it("says so when a write fails and keeps the runs on screen", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const run = (await client.list({})).runs.find((r) => r.runId === "run-flights")!;
    await client.takeControl({ runId: run.runId, baseRevision: run.revision });
    const stale = { ...client, list: async () => ({ runs: [run], nextCursor: null }) };
    render(<BrowserRunsView client={stale} />);
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Nothing changed");
    expect(screen.getByText("Browsing united.com")).toBeTruthy();
  });
});

describe("Settings › Browser › Agent access (84.16)", () => {
  it("asks first on a computer that never answered, then shows mode and sign-ins", async () => {
    render(<AgentAccessSettings client={createBrowserRunsFixtureClient({ scenario: "empty" })} computerId="local" computerName="This Mac" />);
    fireEvent.click(await screen.findByRole("button", { name: "Allow" }));
    expect(await screen.findByTestId("browser-agent-access")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Agents can use the browser" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("No saved sign-ins")).toBeTruthy();
  });
});
