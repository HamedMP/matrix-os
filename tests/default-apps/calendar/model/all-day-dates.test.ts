/**
 * An all-day event belongs to its calendar dates, not to the instants around
 * them. Detects the cache returning the day before's or the day after's
 * all-day event for a day range (its widened overlap test reaches 14 hours
 * into the neighbouring days), in zones east and west of UTC.
 */
import { describe, expect, it } from "vitest";
import { emptyCache, eventsInRange, putEntry } from "../../../../home/apps/calendar/src/model/cache";
import { addDays, dayStartMs } from "../../../../home/apps/calendar/src/model/dates";
import { allDay, event } from "./fixtures";

const iso = (ms: number) => new Date(ms).toISOString();
const days = (first: string, count: number, timeZone: string) => [iso(dayStartMs(first, timeZone)), iso(dayStartMs(addDays(first, count), timeZone))] as const;

const EVENTS = [
  allDay("cal-1/mon", "2026-11-23", "2026-11-24"),
  allDay("cal-1/tue", "2026-11-24", "2026-11-25"),
  allDay("cal-1/wed", "2026-11-25", "2026-11-26"),
  allDay("cal-1/trip", "2026-11-23", "2026-11-26"),
  event({ id: "cal-1/late", start: "2026-11-24T23:30:00Z", end: "2026-11-25T00:30:00Z" }),
];
// A week cached in UTC, wide enough for every zone below.
const cache = putEntry(emptyCache(), { calendarId: "cal-1", start: "2026-11-22T00:00:00Z", end: "2026-11-30T00:00:00Z", events: EVENTS, fetchedAt: 0 });
const allDayIds = (timeZone: string, first: string, count: number) => {
  const [start, end] = days(first, count, timeZone);
  return eventsInRange(cache, ["cal-1"], start, end, timeZone).filter((item) => item.allDay).map((item) => item.id).sort();
};

describe("eventsInRange: all-day events by calendar date", () => {
  for (const timeZone of ["UTC", "Pacific/Auckland", "America/Los_Angeles"]) {
    it(`lists only the all-day events on the requested days in ${timeZone}`, () => {
      expect(allDayIds(timeZone, "2026-11-24", 1)).toEqual(["cal-1/trip", "cal-1/tue"]);
      expect(allDayIds(timeZone, "2026-11-25", 1)).toEqual(["cal-1/trip", "cal-1/wed"]);
      expect(allDayIds(timeZone, "2026-11-24", 2)).toEqual(["cal-1/trip", "cal-1/tue", "cal-1/wed"]);
      // The end date is exclusive: nothing on Thursday.
      expect(allDayIds(timeZone, "2026-11-26", 1)).toEqual([]);
    });
  }

  it("keeps instant overlap for timed events", () => {
    const [tueStart, tueEnd] = days("2026-11-24", 1, "UTC");
    const [wedStart, wedEnd] = days("2026-11-25", 1, "UTC");
    const timed = (start: string, end: string) => eventsInRange(cache, ["cal-1"], start, end, "UTC").filter((item) => !item.allDay).map((item) => item.id);
    expect(timed(tueStart, tueEnd)).toEqual(["cal-1/late"]);
    expect(timed(wedStart, wedEnd)).toEqual(["cal-1/late"]);
    const [thuStart, thuEnd] = days("2026-11-26", 1, "UTC");
    expect(timed(thuStart, thuEnd)).toEqual([]);
  });
});
