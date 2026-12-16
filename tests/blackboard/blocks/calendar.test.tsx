// @vitest-environment jsdom
// Spec 2797 → Catalog (Data): timeline, calendar.week and calendar.month.
// Faults caught: events on the wrong day (time zone), a calendar that invents
// a month instead of following its bound anchor, navigation that is not a real
// labelled control, a timeline out of order.
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockThemeProvider, BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, data: Record<string, unknown> = {}, timeZone = "UTC") {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  render(
    <BlockThemeProvider theme={{ preset: "night" }} timeZone={timeZone}>
      <BlockView definition={definition} node={node} data={data} status="ready" width={720} onEvent={onEvent} />
    </BlockThemeProvider>,
  );
  return { onEvent };
}

describe("timeline", () => {
  it("orders entries by time and formats the time", () => {
    show({ id: "n_tl", type: "timeline" }, { rows: [{ id: "b", title: "Review", at: "2026-12-15T14:30:00Z" }, { id: "a", title: "Standup", at: "2026-12-15T09:30:00Z" }] });
    const items = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(items[0]).toContain("09:30");
    expect(items[0]).toContain("Standup");
    expect(items[1]).toContain("Review");
  });
});

describe("calendar.month", () => {
  const events = [{ id: "1", title: "Standup", date: "2026-12-08T09:00:00Z" }, { id: "2", title: "Demo", date: "2026-12-08T15:00:00Z" }];

  it("draws the anchor's month, marks it as today and marks days with events", () => {
    show({ id: "n_cm", type: "calendar.month" }, { events, anchor: "2026-12-15" });
    expect(screen.getByRole("heading").textContent).toBe("December 2026");
    const grid = screen.getByRole("grid");
    expect(within(grid).getAllByRole("gridcell").filter((cell) => cell.textContent)).toHaveLength(31);
    expect(screen.getByRole("button", { name: /December 15, 2026/ }).getAttribute("aria-current")).toBe("date");
    expect(screen.getByRole("button", { name: /December 8, 2026, 2 events/ })).toBeTruthy();
  });

  it("moves between months with labelled buttons and emits the picked day", () => {
    const { onEvent } = show({ id: "n_cm", type: "calendar.month" }, { events, anchor: "2026-12-15" });
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByRole("heading").textContent).toBe("January 2027");
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    fireEvent.click(screen.getByRole("button", { name: /December 8, 2026/ }));
    expect(onEvent).toHaveBeenCalledWith("daySelect", { date: "2026-12-08" });
  });

  it("places events by the owner's time zone", () => {
    show({ id: "n_cm", type: "calendar.month" }, { events: [{ id: "1", title: "Late", date: "2026-12-08T23:30:00Z" }], anchor: "2026-12-15" }, "Europe/Berlin");
    expect(screen.getByRole("button", { name: /December 9, 2026, 1 event/ })).toBeTruthy();
  });

  it("follows the first event when no anchor is bound", () => {
    show({ id: "n_cm", type: "calendar.month" }, { events: [{ id: "1", title: "Trip", date: "2027-03-04T10:00:00Z" }] });
    expect(screen.getByRole("heading").textContent).toBe("March 2027");
  });
});

describe("calendar.week", () => {
  const events = [
    { id: "1", title: "Standup", start: "2026-12-15T09:30:00Z", end: "2026-12-15T10:00:00Z" },
    { id: "2", title: "Deep work", start: "2026-12-17T15:00:00Z", end: "2026-12-17T17:00:00Z" },
    { id: "3", title: "Next week", start: "2026-12-22T09:00:00Z", end: "2026-12-22T10:00:00Z" },
  ];

  it("puts each event in its day column for the anchor's week", () => {
    show({ id: "n_cw", type: "calendar.week" }, { events, anchor: "2026-12-15" });
    const days = screen.getAllByRole("list");
    expect(days).toHaveLength(7);
    expect(days[0]!.getAttribute("aria-label")).toMatch(/Mon.*14/);
    expect(within(days[1]!).getByText("Standup")).toBeTruthy();
    expect(within(days[3]!).getByText("Deep work")).toBeTruthy();
    expect(screen.queryByText("Next week")).toBeNull();
  });

  it("moves a week at a time and emits the chosen event", () => {
    const { onEvent } = show({ id: "n_cw", type: "calendar.week", props: { days: 5 }, actions: { eventSelect: { op: "view.open" } } }, { events, anchor: "2026-12-15" });
    expect(screen.getAllByRole("list")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    fireEvent.click(screen.getByRole("button", { name: /Next week, / }));
    expect(onEvent).toHaveBeenCalledWith("eventSelect", { row: expect.objectContaining({ id: "3" }) });
  });
});
