// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FleetComputer } from "../../../packages/contracts/src/agents-orchestration/mission/fleet.js";
import { NewGoalDialog } from "../../../packages/ui/src/mission-control/NewGoalDialog.js";
import { MissionControlApp, createMissionFixtureClient } from "../../../packages/ui/src/mission-control/index.js";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
  Element.prototype.scrollIntoView ??= vi.fn();
  Element.prototype.hasPointerCapture ??= vi.fn(() => false);
});
afterEach(cleanup);

const computer = (computerId: string, name: string, cpuPct: number, state: FleetComputer["state"] = "ok"): FleetComputer =>
  ({ computerId, name, state, cpuPct, ramPct: 40, lastSeenAt: null, queuedCount: 0, saturatedSince: null });
const COMPUTERS = [computer("main", "Main computer", 31), computer("build", "build-server", 12), computer("kiki", "kiki-staging", 0, "offline")];

describe("93.8 Agents › Board · create a goal", () => {
  it("sends the plan with one request id, the most-headroom computer, the agent mix, routing and stop limit, then says nothing runs yet", async () => {
    const onCreate = vi.fn(async () => ({}));
    const onCreated = vi.fn();
    render(<NewGoalDialog open programId="prog-1" computers={COMPUTERS} onClose={vi.fn()} onCreate={onCreate} onCreated={onCreated} />);
    const start = screen.getByRole("button", { name: "Start goal" }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), { target: { value: "Ship Notion-like pages" } });
    expect((screen.getByRole("button", { name: /kiki-staging/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: /build-server/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Main computer/ }));
    fireEvent.click(screen.getByRole("button", { name: "One more Claude" }));
    fireEvent.click(start);
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    const input = onCreate.mock.calls[0]![0] as Record<string, unknown>;
    expect(input).toMatchObject({
      programId: "prog-1", title: "Ship Notion-like pages", computerIds: ["build", "main"], agentMix: [{ harness: "claude", count: 2 }],
      needsYouRouting: "inbox_phone", stopAt: { budgetMinor: 2500, maxHours: 4 },
    });
    expect(input.clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(input).not.toHaveProperty("specPath");
    expect(await screen.findByText(/nothing is running yet/)).toBeTruthy();
    expect(onCreated).toHaveBeenCalled();
  });

  it("keeps the same request id when a failed start is retried", async () => {
    const onCreate = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({});
    render(<NewGoalDialog open programId="prog-1" computers={COMPUTERS} onClose={vi.fn()} onCreate={onCreate} onCreated={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), { target: { value: "Retry me" } });
    fireEvent.click(screen.getByRole("button", { name: "Start goal" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start goal" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
    expect(onCreate.mock.calls[1]![0].clientRequestId).toBe(onCreate.mock.calls[0]![0].clientRequestId);
  });

  it("uses a new request id when the goal was edited after a failed start", async () => {
    const onCreate = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({});
    render(<NewGoalDialog open programId="prog-1" computers={COMPUTERS} onClose={vi.fn()} onCreate={onCreate} onCreated={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), { target: { value: "First try" } });
    fireEvent.click(screen.getByRole("button", { name: "Start goal" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), { target: { value: "Second try" } });
    fireEvent.click(screen.getByRole("button", { name: "Start goal" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
    expect(onCreate.mock.calls[1]![0].clientRequestId).not.toBe(onCreate.mock.calls[0]![0].clientRequestId);
  });
});

describe("93.8 a fresh owner's first goal (no program yet)", () => {
  it("offers New goal on the empty Board, sends no programId, and shows the goal after the Board refreshes", async () => {
    const client = createMissionFixtureClient({ now: () => new Date("2026-12-09T10:00:00.000Z"), story: "first-goal" });
    const create = vi.spyOn(client.goals, "create");
    render(<MissionControlApp client={client} now={new Date("2026-12-09T10:00:00.000Z")} />);
    expect(await screen.findByText("Your Board has no goals yet")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Add a goal" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), { target: { value: "Verify launch" } });
    fireEvent.click(screen.getByRole("button", { name: "Start goal" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]![0]).not.toHaveProperty("programId");
    expect(await screen.findByText(/nothing is running yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByText("Verify launch")).toBeTruthy();
    // A goal with no planned layers says so instead of "0 of 0 layers" (seen live on QA :3890).
    const row = screen.getByText("Verify launch").closest("tr")!;
    expect(row.textContent).toContain("1 agent · Main computer");
    expect(row.textContent).toContain("Not planned yet");
    expect(row.textContent).not.toContain("0 of 0 layers");
    expect(await screen.findByText("1 goal across 1 computer")).toBeTruthy();
    // Its drawer says "No layers yet" once, without a "Layers · 0 of 0 merged" heading above it.
    fireEvent.click(screen.getByRole("button", { name: /Verify launch/ }));
    const drawer = await screen.findByRole("dialog", { name: /Verify launch/ });
    expect(within(drawer).getByText("No layers yet")).toBeTruthy();
    expect(drawer.textContent).not.toContain("0 of 0 merged");
  });
});
