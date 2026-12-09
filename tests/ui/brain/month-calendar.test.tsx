// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrainTreePage } from "../../../packages/contracts/src/brain/index";
import { MonthCalendar } from "../../../packages/ui/src/brain/MonthCalendar";
import { monthGrid } from "../../../packages/ui/src/brain/month-grid";

void React;
afterEach(() => { cleanup(); });

const note = (name: string) => ({ path: `Daily/${name}`, name, kind: "note" as const, updatedAt: "2026-12-01T00:00:00.000Z" });

function client(pages: BrainTreePage[]) {
  const tree = vi.fn(async (_dir?: string, cursor?: string) => pages[cursor ? Number(cursor) : 0] ?? { dir: "Daily", entries: [], nextCursor: null });
  return { vault: { tree } };
}

describe("monthGrid", () => {
  it("starts weeks on Monday and pads the first week", () => {
    const grid = monthGrid("2026-12-07");
    expect(grid.label).toBe("December 2026");
    // 1 Dec 2026 is a Tuesday: one empty slot before it.
    expect(grid.cells.slice(0, 2)).toEqual([null, "2026-12-01"]);
    expect(grid.cells.filter(Boolean)).toHaveLength(31);
  });
});

describe("MonthCalendar", () => {
  it("marks only days that have a daily note, rings today and selects the open day", async () => {
    const c = client([
      { dir: "Daily", entries: [note("2026-12-03.md"), note("2026-12-05.md"), note("not-a-date.md"), { path: "Daily/Old", name: "Old", kind: "folder", noteCount: 2 }], nextCursor: "1" },
      { dir: "Daily", entries: [note("2026-12-12.md")], nextCursor: "2" },
      { dir: "Daily", entries: [note("2026-12-20.md")], nextCursor: null },
    ]);
    render(<MonthCalendar client={c} date="2026-12-07" today="2026-12-08" changeSeq={0} onPick={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("gridcell", { name: /^3 December 2026, has a note/ })).toBeInTheDocument());
    expect(screen.getByRole("gridcell", { name: /^12 December 2026, has a note/ })).toBeInTheDocument();
    // Only two pages are read: the 20th (page 3) is never marked as if it had a note.
    expect(c.vault.tree).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("gridcell", { name: /^20 December 2026, has a note/ })).not.toBeInTheDocument();
    expect(screen.getByRole("gridcell", { name: /^8 December 2026/ })).toHaveAttribute("data-today", "true");
    expect(screen.getByRole("gridcell", { name: /^7 December 2026/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("gridcell", { name: /^4 December 2026$/ })).toBeInTheDocument();
  });

  it("opens a day on click and moves with the arrow keys, Enter opening the focused day", async () => {
    const onPick = vi.fn();
    render(<MonthCalendar client={client([{ dir: "Daily", entries: [], nextCursor: null }])} date="2026-12-07" today="2026-12-08" changeSeq={0} onPick={onPick} />);
    const seventh = await screen.findByRole("gridcell", { name: /^7 December 2026/ });
    fireEvent.click(screen.getByRole("gridcell", { name: /^10 December 2026/ }));
    expect(onPick).toHaveBeenLastCalledWith("2026-12-10");
    await act(async () => { seventh.focus(); });
    fireEvent.keyDown(seventh, { key: "ArrowRight" });
    expect(screen.getByRole("gridcell", { name: /^8 December 2026/ })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(screen.getByRole("gridcell", { name: /^15 December 2026/ })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(onPick).toHaveBeenLastCalledWith("2026-12-15");
    // Crossing the month boundary shows the next month.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(screen.getByText("January 2027")).toBeInTheDocument();
    expect(screen.getByRole("gridcell", { name: /^5 January 2027/ })).toHaveFocus();
  });
});
