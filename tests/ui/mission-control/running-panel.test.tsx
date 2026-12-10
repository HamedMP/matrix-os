// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage.js";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store.js";
import { createMissionFixtureClient, MissionRunningPanel, setMissionClientResolver } from "../../../packages/ui/src/mission-control/index.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
const store = createAgentsInboxStore({ computers: [] });
let unbind: (() => void) | undefined;
afterEach(() => {
  cleanup();
  unbind?.();
  unbind = undefined;
  store.stop();
});

it("shows queued jobs and Fleet on Agents Running without offering undispatched actions", async () => {
  const mission = createMissionFixtureClient({ now, story: "saturated" });
  unbind = setMissionClientResolver(() => mission);
  render(<AgentsPage store={store} device="web" onOpen={vi.fn()} onBack={vi.fn()} runningMission={<MissionRunningPanel />} />);

  const page = screen.getByTestId("agents-page");
  const queue = await within(page).findByRole("region", { name: "build-server queue" });
  expect(within(queue).getByText("build-server saturated · 3 queued")).toBeTruthy();
  expect(await within(queue).findByText("est. start 2 min")).toBeTruthy();
  expect(within(queue).getByText("New agent · codex")).toBeTruthy();
  expect(within(queue).queryByRole("button", { name: "Run on Main computer" })).toBeNull();
  expect(within(queue).queryAllByRole("button", { name: "Start anyway" })).toHaveLength(0);
  expect(within(page).queryByRole("button", { name: /Move .*agents/ })).toBeNull();

  fireEvent.click(within(page).getByRole("button", { name: "Open fleet" }));
  const fleet = await within(page).findByRole("dialog", { name: "Fleet" });
  expect(await within(fleet).findByText("Claude Max runs out in ~40m")).toBeTruthy();
  expect(within(fleet).queryByRole("button", { name: /Move .*agents/ })).toBeNull();
  fireEvent.click(within(fleet).getByRole("button", { name: "Close" }));
  expect(within(page).queryByRole("dialog", { name: "Fleet" })).toBeNull();
  expect(within(page).getByTestId("heavy-queue")).toBe(queue);
  fireEvent.click(within(page).getByRole("tab", { name: /Activity/ }));
  expect(within(page).queryByTestId("heavy-queue")).toBeNull();
});
