// Outcome: Studio Schedules (3e.2–3e.4) reads times the way Figma writes them, in the person's time
// zone: "Today 09:00", "Tomorrow 07:30", "Tonight 02:00", "Mon 09:00", "Last Fri", and durations
// "40s", "3m", "4m 12s". The New schedule dialog (3e.3) turns days + a time into the shared cron and
// previews the next runs. Faults detected: labels computed in UTC instead of the chosen zone, a
// previous-week run named like this week's, seconds padded wrongly, a weekday set that compiles to
// the wrong cron, and a preview that includes today's slot after it has passed.
import { describe, expect, it } from "vitest";
import { cronForDays, durationLabel, nextCronOccurrence, nextRunsPreview, whenLabel } from "../../../packages/ui/src/schedules/schedule-time.js";

const TZ = "Europe/Berlin";
// Wednesday 9 Dec 2026, 09:02:30 in Berlin.
const NOW = new Date("2026-12-09T09:02:30+01:00");

describe("whenLabel", () => {
  it("names nearby days relative to now, in the given time zone", () => {
    expect(whenLabel("2026-12-09T09:00:00+01:00", NOW, TZ)).toBe("Today 09:00");
    expect(whenLabel("2026-12-10T07:30:00+01:00", NOW, TZ)).toBe("Tomorrow 07:30");
    expect(whenLabel("2026-12-10T02:00:00+01:00", NOW, TZ)).toBe("Tonight 02:00");
    expect(whenLabel("2026-12-08T09:00:00+01:00", NOW, TZ)).toBe("Yesterday 09:00");
    expect(whenLabel("2026-12-07T09:00:00+01:00", NOW, TZ)).toBe("Mon 09:00");
    expect(whenLabel("2026-12-04T15:00:00+01:00", NOW, TZ)).toBe("Last Fri");
    expect(whenLabel("2026-11-20T15:00:00+01:00", NOW, TZ)).toBe("20 Nov");
  });

  it("uses the zone's calendar day, not UTC's", () => {
    // 23:30 UTC on the 8th is already the 9th in Berlin.
    expect(whenLabel("2026-12-08T23:30:00Z", NOW, TZ)).toBe("Today 00:30");
  });
});

describe("durationLabel", () => {
  it("shows seconds under a minute, whole minutes, and padded seconds otherwise", () => {
    expect(durationLabel(40_000)).toBe("40s");
    expect(durationLabel(180_000)).toBe("3m");
    expect(durationLabel(182_000)).toBe("3m 02s");
    expect(durationLabel(252_000)).toBe("4m 12s");
    expect(durationLabel(3_720_000)).toBe("1h 2m");
  });
});

describe("weekly schedule helpers (3e.3)", () => {
  it("compiles the chosen days and time into the shared cron", () => {
    expect(cronForDays([1, 2, 3, 4, 5], "09:00")).toBe("0 9 * * 1-5");
    expect(cronForDays([0, 1, 2, 3, 4, 5, 6], "07:30")).toBe("30 7 * * *");
    expect(cronForDays([5], "15:00")).toBe("0 15 * * 5");
    expect(cronForDays([1, 3], "08:05")).toBe("5 8 * * 1,3");
  });

  it("previews the next three runs, skipping today's slot once it has passed", () => {
    expect(nextRunsPreview([1, 2, 3, 4, 5], "09:00", NOW, TZ)).toBe("Thu, Fri, Mon 09:00");
    expect(nextRunsPreview([1, 2, 3, 4, 5], "18:00", NOW, TZ)).toBe("Wed, Thu, Fri 18:00");
    expect(nextRunsPreview([], "09:00", NOW, TZ)).toBe("");
  });
});

describe("nextCronOccurrence (the Next column for cron jobs)", () => {
  it("finds the next run in the job's own zone, skipping today's slot once it has passed", () => {
    expect(nextCronOccurrence("0 9 * * 1-5", TZ, NOW)).toBe("2026-12-10T08:00:00.000Z");
    expect(nextCronOccurrence("0 18 * * 1-5", TZ, NOW)).toBe("2026-12-09T17:00:00.000Z");
    expect(nextCronOccurrence("0 2 * * *", TZ, NOW)).toBe("2026-12-10T01:00:00.000Z");
    expect(nextCronOccurrence("0 15 * * 5", TZ, NOW)).toBe("2026-12-11T14:00:00.000Z");
    expect(nextCronOccurrence("30 9 * * 1,3", "America/New_York", NOW)).toBe("2026-12-09T14:30:00.000Z");
  });

  it("follows daylight saving time in the zone", () => {
    // Berlin moves to summer time on 29 Mar 2026 at 02:00 → 03:00.
    expect(nextCronOccurrence("0 9 * * *", TZ, new Date("2026-03-28T12:00:00Z"))).toBe("2026-03-29T07:00:00.000Z");
  });

  it("returns null for expressions it can't read safely", () => {
    expect(nextCronOccurrence("*/5 * * * *", TZ, NOW)).toBeNull();
    expect(nextCronOccurrence("0 9 1 * *", TZ, NOW)).toBeNull();
  });
});
