import { describe, expect, it } from "vitest";
import { groupEvents, type EventItem } from "../../../../home/apps/events/src/model";

const event = (title: string, date: string): EventItem => ({ id: title, title, date, time: "", place: "", notes: "" });

describe("events model", () => {
  it("groups upcoming events into this week, next week and later (weeks start Monday)", () => {
    const groups = groupEvents([event("Past", "2026-12-06"), event("Dentist", "2026-12-08"), event("Club", "2026-12-13"), event("Dinner", "2026-12-16"), event("Trip", "2027-05-14")], "2026-12-08");
    expect(groups.map((g) => [g.label, g.items.map((e) => e.title)])).toEqual([
      ["This week", ["Dentist", "Club"]], ["Next week", ["Dinner"]], ["Later", ["Trip"]],
    ]);
    expect(groupEvents([], "2026-12-08")).toEqual([]);
  });
});
