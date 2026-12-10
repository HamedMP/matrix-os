// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentsMissionClient } from "@matrix-os/client";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage.js";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store.js";
import { createMissionFixtureClient, MissionRunningPanel, setMissionClientResolver } from "../../../packages/ui/src/mission-control/index.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
let release: (() => void) | undefined;
afterEach(() => {
  cleanup();
  release?.();
  release = undefined;
  vi.useRealTimers();
});

function renderRunning(mission: AgentsMissionClient) {
  const store = createAgentsInboxStore({ computers: [] });
  const unbind = setMissionClientResolver(() => mission);
  release = () => { unbind(); store.stop(); };
  render(<AgentsPage store={store} device="web" onOpen={vi.fn()} onBack={vi.fn()} runningMission={<MissionRunningPanel />} />);
  return within(screen.getByTestId("agents-page"));
}

it("shows queued jobs and Fleet on Agents Running without offering undispatched actions", async () => {
  const mission = createMissionFixtureClient({ now, story: "saturated" });
  const page = renderRunning(mission);

  const queue = await page.findByRole("region", { name: "build-server queue" });
  expect(within(queue).getByText("build-server saturated · 3 queued")).toBeTruthy();
  expect(await within(queue).findByText("Reported estimate · 2 min")).toBeTruthy();
  expect(within(queue).getByText("New agent · codex")).toBeTruthy();
  expect(within(queue).queryByRole("button", { name: "Run on Main computer" })).toBeNull();
  expect(within(queue).queryAllByRole("button", { name: "Start anyway" })).toHaveLength(0);
  expect(page.queryByRole("button", { name: /Move .*agents/ })).toBeNull();

  fireEvent.click(page.getByRole("button", { name: "Open fleet" }));
  const fleet = await page.findByRole("dialog", { name: "Fleet" });
  expect(await within(fleet).findByText("Claude Max runs out in ~40m")).toBeTruthy();
  expect(within(fleet).queryByRole("button", { name: /Move .*agents/ })).toBeNull();
  fireEvent.click(within(fleet).getByRole("button", { name: "Close" }));
  expect(page.queryByRole("dialog", { name: "Fleet" })).toBeNull();
  expect(page.getByTestId("heavy-queue")).toBe(queue);
  fireEvent.click(page.getByRole("tab", { name: /Activity/ }));
  expect(page.queryByTestId("heavy-queue")).toBeNull();
});

it.each(["fleet", "queue"] as const)("keeps cached jobs marked stale until a failed %s refresh recovers", async (source) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const mission = createMissionFixtureClient({ now, story: "saturated" });
  const fleet = await mission.fleet.get();
  const jobs = await mission.heavyQueue.list({});
  const readFleet = vi.spyOn(mission.fleet, "get");
  const readQueue = vi.spyOn(mission.heavyQueue, "list");
  const page = renderRunning(mission);
  await page.findByText("New agent · codex");

  const read = source === "fleet" ? readFleet : readQueue;
  read.mockRejectedValueOnce(new Error("unavailable"));
  await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });

  const stale = await page.findByText("Capacity data is stale · showing the last update");
  expect(page.getByText("New agent · codex")).toBeTruthy();
  expect(page.getAllByText("Estimate unavailable")).toHaveLength(3);

  readFleet.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(fleet), 1_000)));
  readQueue.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(jobs), 1_000)));
  fireEvent.click(within(stale.parentElement!).getByRole("button", { name: "Retry" }));
  expect(page.getByText("Capacity data is stale · showing the last update")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(1_100); });
  expect(page.queryByText("Capacity data is stale · showing the last update")).toBeNull();
  expect(page.getByText("Reported estimate · 2 min")).toBeTruthy();
});
