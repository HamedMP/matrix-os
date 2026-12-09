// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { TriggersTab } from "../../../packages/ui/src/rabbits/triggers/TriggersTab.js";
import { TriggersView } from "../../../packages/ui/src/rabbits/triggers/TriggersView.js";

// 34.6 mounted on real data: the rabbit's routines are its Schedule triggers, and the run history is its finished
// schedule runs. Faults caught: another rabbit's routine listed here, a switch that pretends to pause a routine
// when no pause endpoint exists, an unfinished run shown as OK.

afterEach(cleanup);
const me = "bot_0123456789abcdef";
const other = "bot_fedcba9876543210";
const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
const anHourAgo = new Date(Date.now() - 3_600_000).toISOString();

function client() {
  return {
    routineDay: vi.fn(async () => ({
      blocks: [
        { rabbitId: me, routineId: "rt_standup", name: "Morning standup", at: anHourAgo, active: true },
        { rabbitId: me, routineId: "rt_standup", name: "Morning standup", at: inAnHour, active: true },
        { rabbitId: me, routineId: "rt_digest", name: "Weekly digest", at: anHourAgo, active: false },
        { rabbitId: other, routineId: "rt_other", name: "Someone else's routine", at: inAnHour, active: true },
      ],
      frequent: [{ rabbitId: me, routineId: "rt_inbox", name: "Inbox sweep", fires: 96, active: true }],
    })),
    activity: vi.fn(async () => ({ nextCursor: null, runs: [
      { taskId: "task_run000001", startedAt: anHourAgo, tookMs: 40_000, trigger: "schedule" as const, status: "completed" as const, pendingApproval: false },
      { taskId: "task_run000002", startedAt: anHourAgo, tookMs: 4_000, trigger: "schedule" as const, status: "failed" as const, pendingApproval: false },
      { taskId: "task_run000003", startedAt: anHourAgo, tookMs: null, trigger: "schedule" as const, status: "running" as const, pendingApproval: false },
      { taskId: "task_run000004", startedAt: anHourAgo, tookMs: 1_000, trigger: "chat" as const, status: "completed" as const, pendingApproval: false },
    ] })),
  } as unknown as RabbitsClient;
}

describe("TriggersTab (34.6 on real data)", () => {
  it("lists only this rabbit's routines as Schedule triggers, with read-only switches and finished schedule runs", async () => {
    render(<TriggersTab client={client()} rabbitId={me} name="Pixel" />);
    expect(await screen.findByText("Schedule · Morning standup")).toBeTruthy();
    expect(screen.getByText(/^Next today at \d\d:\d\d$/)).toBeTruthy();
    expect(screen.getByText("Schedule · Weekly digest")).toBeTruthy();
    expect(screen.getByText("Paused")).toBeTruthy();
    expect(screen.getByText("Schedule · Inbox sweep")).toBeTruthy();
    expect(screen.getByText("Runs 96 times today")).toBeTruthy();
    expect(screen.queryByText(/Someone else's routine/)).toBeNull();
    const switches = screen.getAllByRole("switch");
    expect(switches.map((toggle) => toggle.getAttribute("aria-checked"))).toEqual(["true", "false", "true"]);
    expect(switches.every((toggle) => (toggle as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.queryByRole("button", { name: /^Test / })).toBeNull();
    const history = screen.getByRole("region", { name: "Run history" });
    expect(within(history).getAllByText(/^(OK|Failed)$/).map((pill) => pill.textContent)).toEqual(["OK", "Failed"]);
  });

  it("shows the next run today and lists the newest run first (live Figma 34.6)", async () => {
    const older = new Date(Date.now() - 7_200_000).toISOString();
    const newer = new Date(Date.now() - 600_000).toISOString();
    const fake = Object.assign(client(), { activity: vi.fn(async () => ({ nextCursor: null, runs: [
      { taskId: "task_run000010", startedAt: older, tookMs: 1_000, trigger: "schedule" as const, status: "failed" as const, pendingApproval: false },
      { taskId: "task_run000011", startedAt: newer, tookMs: 1_000, trigger: "schedule" as const, status: "completed" as const, pendingApproval: false },
    ] })) });
    render(<TriggersTab client={fake} rabbitId={me} name="Pixel" />);
    const history = await screen.findByRole("region", { name: "Run history" });
    expect(within(history).getByText(/^Next run: today \d\d:\d\d$/)).toBeTruthy();
    expect(within(history).getAllByText(/^(OK|Failed)$/).map((pill) => pill.textContent)).toEqual(["OK", "Failed"]);
  });

  it("says so when the rabbit has no routines yet", async () => {
    const empty = { routineDay: vi.fn(async () => ({ blocks: [], frequent: [] })), activity: vi.fn(async () => ({ runs: [], nextCursor: null })) } as unknown as RabbitsClient;
    render(<TriggersTab client={empty} rabbitId={me} name="Pixel" />);
    expect(await screen.findByText(/No triggers yet/)).toBeTruthy();
  });
});

describe("TriggersView without actions", () => {
  it("renders the switch read-only and hides Test when the host cannot act", () => {
    render(<TriggersView name="Pixel" triggers={[{ id: "rt_1", kind: "schedule", title: "Schedule", detail: "Daily", enabled: true }]} runs={[]} />);
    const toggle = screen.getByRole("switch", { name: "Schedule" }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(screen.queryByRole("button", { name: "Test Schedule" })).toBeNull();
  });
});
