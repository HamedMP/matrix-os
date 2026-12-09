// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RabbitSummarySchema } from "../../../packages/contracts/src/rabbits/index.js";
import { DailyRoutine } from "../../../packages/ui/src/rabbits/routine/DailyRoutine.js";
import type { RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";

afterEach(cleanup);
const at = new Date().toISOString();
const pixel = RabbitSummarySchema.parse({ rabbitId: "bot_aaaaaaaaaaaaaaaa", handle: "pixel", name: "Pixel", career: "Engineer", isMatrixRabbit: false, scope: "personal",
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state: "idle", asOf: at }, home: { computerId: null, label: "Main", kind: "matrix" },
  today: { kind: "unknown" }, revision: 1, createdAt: at, updatedAt: at });

describe("DailyRoutine (R.7)", () => {
  it("places each routine on the day and names it in text, paused ones marked", async () => {
    const routineDay = vi.fn(async () => ({ blocks: [
      { rabbitId: pixel.rabbitId, routineId: "rt_1", name: "Standup", at: "2026-12-08T07:30:00.000Z", active: true },
      { rabbitId: pixel.rabbitId, routineId: "rt_2", name: "Sweep", at: "2026-12-08T12:00:00.000Z", active: false },
    ], frequent: [{ rabbitId: pixel.rabbitId, routineId: "rt_3", name: "Watch CI", fires: 1440, active: true }] }));
    render(<DailyRoutine client={{ routineDay } as unknown as RabbitsClient} rabbits={[pixel]} onBack={() => undefined} timeZone="UTC" />);
    expect(await screen.findByText(/Standup at 07:30/)).toBeTruthy();
    expect(screen.getByText(/Sweep at 12:00, paused/)).toBeTruthy();
    expect(screen.getByText(/Watch CI · runs 1440 times this day/)).toBeTruthy();
    expect(routineDay).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), "UTC");
  });

  it("shows labelled time chips and the frequent routine inside its rabbit's row, like live Figma R.7", async () => {
    const routineDay = vi.fn(async () => ({ blocks: [
      { rabbitId: pixel.rabbitId, routineId: "rt_1", name: "Review PRs", at: "2026-12-08T09:00:00.000Z", active: true },
    ], frequent: [{ rabbitId: pixel.rabbitId, routineId: "rt_3", name: "Check CI", fires: 48, active: true }] }));
    render(<DailyRoutine client={{ routineDay } as unknown as RabbitsClient} rabbits={[pixel]} onBack={() => undefined} timeZone="UTC" />);
    const chip = await screen.findByText("09:00 Review PRs");
    expect(chip.closest(".matrix-rabbit-routine-block")).toBeTruthy();
    const row = chip.closest("li")!;
    expect(row.querySelector('.matrix-rabbit-routine-block[data-frequent] [aria-hidden="true"]')?.textContent).toBe("48× today · Check CI");
    expect(screen.getByText(/times in your time zone/)).toBeTruthy();
  });

  it("starts the day at 06:00 and wraps the small hours to the end, like live Figma R.7", async () => {
    const routineDay = vi.fn(async () => ({ blocks: [
      { rabbitId: pixel.rabbitId, routineId: "rt_1", name: "Plan", at: "2026-12-08T06:00:00.000Z", active: true },
      { rabbitId: pixel.rabbitId, routineId: "rt_2", name: "Lighthouse", at: "2026-12-08T02:00:00.000Z", active: true },
    ], frequent: [] }));
    const { container } = render(<DailyRoutine client={{ routineDay } as unknown as RabbitsClient} rabbits={[pixel]} onBack={() => undefined} timeZone="UTC" />);
    const plan = (await screen.findByText("06:00 Plan")).closest<HTMLElement>(".matrix-rabbit-routine-block")!;
    const lighthouse = screen.getByText("02:00 Lighthouse").closest<HTMLElement>(".matrix-rabbit-routine-block")!;
    expect(parseFloat(plan.style.left)).toBe(0);
    expect(parseFloat(lighthouse.style.left)).toBeCloseTo((20 / 24) * 100, 3);
    const axis = [...container.querySelectorAll(".matrix-rabbit-routine-axis span")].map((label) => label.textContent);
    expect(axis).toEqual(["06:00", "09:00", "12:00", "15:00", "18:00", "21:00", "00:00", "03:00"]);
  });

  it("says when nothing runs that day", async () => {
    render(<DailyRoutine client={{ routineDay: vi.fn(async () => ({ blocks: [], frequent: [] })) } as unknown as RabbitsClient} rabbits={[pixel]} onBack={() => undefined} timeZone="UTC" />);
    expect(await screen.findByText("No routines run on this day.")).toBeTruthy();
  });
});
