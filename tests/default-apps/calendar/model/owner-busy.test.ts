/**
 * The owner's own events as busy time. An all-day vacation or out-of-office
 * day must block suggestions over its dates, in the owner's zone; an all-day
 * event shown as free (a birthday, a holiday) must not.
 */
import { describe, expect, it } from "vitest";
import { ownerBusyBlocks } from "../../../../home/apps/calendar/src/model/owner-busy";
import { createMemoryPersistence } from "../../../../home/apps/calendar/src/model/preferences";
import { createCalendarStore } from "../../../../home/apps/calendar/src/model/store";
import { calendarInfo, FakeCalendarProvider } from "./fake-provider";
import { allDay, event } from "./fixtures";

const NY = "America/New_York";

describe("owner busy time", () => {
  it("blocks an all-day event over its dates in the owner's zone, end date exclusive", () => {
    const blocks = ownerBusyBlocks([allDay("cal-1/trip", "2026-11-25", "2026-11-27")], "me@example.com", NY);
    expect(blocks).toEqual([{ address: "me@example.com", start: "2026-11-25T00:00:00-05:00", end: "2026-11-27T00:00:00-05:00", status: "busy" }]);
  });

  it("uses each date's own midnight across a daylight-saving change", () => {
    // US clocks go forward on 14 March 2027 and back on 7 November 2027.
    const [spring, fall] = ownerBusyBlocks([
      allDay("cal-1/spring", "2027-03-13", "2027-03-16"),
      allDay("cal-1/fall", "2027-11-07", "2027-11-08"),
    ], "me@example.com", NY);
    expect(spring).toMatchObject({ start: "2027-03-13T00:00:00-05:00", end: "2027-03-16T00:00:00-04:00" });
    expect(fall).toMatchObject({ start: "2027-11-07T00:00:00-04:00", end: "2027-11-08T00:00:00-05:00" });
    expect(Date.parse(fall.end) - Date.parse(fall.start)).toBe(25 * 60 * 60 * 1000);
  });

  it("keeps out-of-office days as out of office and leaves free events out", () => {
    const blocks = ownerBusyBlocks([
      allDay("cal-1/away", "2026-11-25", "2026-11-26", { showAs: "outOfOffice" }),
      allDay("cal-1/birthday", "2026-11-24", "2026-11-25", { showAs: "free" }),
      event({ id: "cal-1/focus", start: "2026-11-24T15:00:00Z", end: "2026-11-24T16:00:00Z", showAs: "free" }),
      allDay("cal-1/declined", "2026-11-26", "2026-11-27", { myResponse: "declined" }),
      event({ id: "cal-1/maybe", start: "2026-11-24T17:00:00Z", end: "2026-11-24T18:00:00Z", myResponse: "tentative" }),
    ], "me@example.com", NY);
    expect(blocks).toEqual([
      { address: "me@example.com", start: "2026-11-25T00:00:00-05:00", end: "2026-11-26T00:00:00-05:00", status: "outOfOffice" },
      { address: "me@example.com", start: "2026-11-24T17:00:00Z", end: "2026-11-24T18:00:00Z", status: "tentative" },
    ]);
  });

  it("leaves out the event being moved", () => {
    expect(ownerBusyBlocks([allDay("cal-1/trip", "2026-11-25", "2026-11-26")], null, NY, "cal-1/trip")).toEqual([]);
  });
});

describe("calendar store: the composer's suggestions respect all-day events", () => {
  it("suggests no time on a busy all-day day, but does on a free one", async () => {
    const provider = new FakeCalendarProvider([calendarInfo("work", { primary: true })]);
    // Monday 23 November 2026, 10:00 in New York. Vacation Monday to Wednesday; a free birthday on Thursday.
    provider.events = [
      allDay("work/vacation", "2026-11-23", "2026-11-26", { calendarId: "work" }),
      allDay("work/birthday", "2026-11-26", "2026-11-27", { calendarId: "work", showAs: "free" }),
    ];
    const store = createCalendarStore({
      connect: async () => [{ account: { id: "google:me@example.com", provider: "google", address: "me@example.com", displayName: "Me" }, provider }],
      persistence: createMemoryPersistence({ preferences: { timeZone: NY } }),
      now: () => Date.parse("2026-11-23T15:00:00Z"),
      log: () => undefined,
    });
    await store.init();
    const [first] = store.findSlots({ durationMinutes: 30, maxResults: 1 });
    expect(first.start).toBe("2026-11-26T09:00:00-05:00");
  });
});
