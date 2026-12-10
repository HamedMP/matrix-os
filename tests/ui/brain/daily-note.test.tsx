// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainDailyResponseSchema, type BrainDailyResponse } from "../../../packages/contracts/src/brain/index";
import { DailyNote } from "../../../packages/ui/src/brain/DailyNote";
import { shiftDate } from "../../../packages/ui/src/brain/brain-format";

afterEach(() => { cleanup(); });

const daily: BrainDailyResponse = {
  date: "2026-12-08", path: "Daily/2026-12-08.md",
  note: { path: "Daily/2026-12-08.md", content: "# 2026-12-08\n", etag: "a".repeat(32), updatedAt: "2026-12-08T08:00:00.000Z" },
  captured: [{ id: "00000000-0000-4000-8000-000000000001", text: "Book the ramen place Leo mentioned", createdAt: "2026-12-08T11:40:00.000Z", channel: "telegram" }],
  onThisDay: [{ path: "Daily/2025-12-08.md", date: "2025-12-08", excerpt: "Booked the Porto weekend." }],
  unavailablePanels: ["calendar", "tasks", "brief"],
};

function setup(response = daily, toolbarActions?: React.ReactNode, today = "2026-12-08") {
  const client = {
    daily: { open: vi.fn(async () => response), get: vi.fn(async () => response) },
    vault: { tree: vi.fn(async () => ({ dir: "Daily", entries: [], nextCursor: null })) },
  };
  const props = { onOpened: vi.fn(), onOpenNote: vi.fn(), onChangeDate: vi.fn(), onCapture: vi.fn() };
  render(<DailyNote client={client} date="2026-12-08" today={today} changeSeq={0} editor={<p>editor</p>} toolbarActions={toolbarActions} {...props} />);
  return { client, ...props };
}

describe("Brain DailyNote", () => {
  it("opens the day's note once and shows Captured today and On this day", async () => {
    const h = setup();
    expect(await screen.findByText("Book the ramen place Leo mentioned")).toBeInTheDocument();
    expect(screen.getByText(/Telegram/)).toBeInTheDocument();
    expect(h.client.daily.open).toHaveBeenCalledWith("2026-12-08");
    expect(h.onOpened).toHaveBeenCalledWith("Daily/2026-12-08.md");
    fireEvent.click(screen.getByText("Booked the Porto weekend."));
    expect(h.onOpenNote).toHaveBeenCalledWith("Daily/2025-12-08.md");
    expect(screen.getByText("editor")).toBeInTheDocument();
  });

  it("hides panels whose producers are unavailable instead of showing them empty", async () => {
    setup();
    await screen.findByText("Captured today");
    expect(screen.queryByText(/calendar/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Tasks$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/morning brief/i)).not.toBeInTheDocument();
  });

  it("labels captures on a previous date with a date-neutral heading and landmark", async () => {
    setup(daily, undefined, "2026-12-09");
    const captures = await screen.findByRole("region", { name: "Captures", exact: true });
    expect(within(captures).getByRole("heading", { name: "Captures", exact: true })).toBeVisible();
    expect(within(captures).getByText("Book the ramen place Leo mentioned")).toBeVisible();
  });

  it("hides On this day when there is nothing, and says nothing was captured yet", async () => {
    setup({ ...daily, captured: [], onThisDay: [] });
    expect(await screen.findByText(/Nothing captured yet/)).toBeInTheDocument();
    expect(screen.queryByText(/On this day/)).not.toBeInTheDocument();
  });

  it("moves between days", async () => {
    const h = setup();
    await screen.findByText("Captured today");
    fireEvent.click(screen.getByRole("button", { name: "Previous day" }));
    expect(h.onChangeDate).toHaveBeenCalledWith("2026-12-07");
    expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(screen.getByRole("button", { name: "Today" })).toBeDisabled();
  });

  it("puts captures and supplied calendar and task data alongside the note in Studio", async () => {
    const response = {
      ...daily,
      unavailablePanels: [],
      calendar: [{ id: "event", title: "Dentist check-up", startsAt: "2026-12-08T10:00:00.000Z" }],
      tasks: [{ id: "task", title: "Take the bins out", done: false, sourceLabel: "Chores" }],
      brief: { title: "Morning brief", text: "Lunch with Sam at noon.", sourceLabel: "Routine · Pip" },
    };
    setup(BrainDailyResponseSchema.parse(response), <button type="button">Capture</button>);
    const entries = screen.getByRole("region", { name: "Day’s entries" });
    expect(await within(entries).findByText("Dentist check-up")).toBeInTheDocument();
    expect(within(entries).getByText("Book the ramen place Leo mentioned")).toBeInTheDocument();
    expect(within(entries).getByText("Take the bins out")).toBeInTheDocument();
    expect(within(entries).getByText("editor")).toBeInTheDocument();
    expect(within(screen.getByRole("complementary", { name: "Daily context" })).getByText("Lunch with Sam at noon.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Capture", exact: true })).toHaveLength(1);
  });

  it("does not show a previous date’s request error while opening another day", async () => {
    const client = {
      daily: { open: vi.fn().mockRejectedValueOnce(new Error("request failed")).mockImplementationOnce(() => new Promise(() => {})), get: vi.fn() },
      vault: { tree: vi.fn() },
    };
    const props = { client, today: "2026-12-08", changeSeq: 0, editor: null, onOpened: vi.fn(), onOpenNote: vi.fn(), onChangeDate: vi.fn(), onCapture: vi.fn() };
    const { rerender } = render(<DailyNote date="2026-12-08" {...props} />);
    await screen.findByRole("alert");

    rerender(<DailyNote date="2026-12-09" {...props} />);

    expect(screen.getByRole("region", { name: "Daily note 2026-12-09" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
