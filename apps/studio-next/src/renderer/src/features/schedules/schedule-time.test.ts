import { describe, expect, it } from "vitest";
import { cronForDays, describeSchedule, nextCronOccurrence, nextRun, nextRunsPreview, simpleCron, whenLabel } from "./schedule-time";

// Wednesday 9 Dec 2026, 22:00 UTC = 23:00 in Berlin.
const now = new Date("2026-12-09T22:00:00.000Z");

describe("Schedules time words (3e.2, 3e.3)", () => {
  it("writes weekday and daily crons the way the table shows them, and never shows raw cron", () => {
    expect(describeSchedule({ type: "cron", cron: "0 9 * * 1-5" }, "UTC")).toBe("Weekdays 09:00");
    expect(describeSchedule({ type: "cron", cron: "30 7 * * *" }, "UTC")).toBe("Every day 07:30");
    expect(describeSchedule({ type: "cron", cron: "0 15 * * 5" }, "UTC")).toBe("Fridays 15:00");
    expect(describeSchedule({ type: "cron", cron: "*/5 * * * *" }, "UTC")).toBe("Custom");
    expect(describeSchedule({ type: "interval", intervalMs: 3_600_000 }, "UTC")).toBe("Every hour");
  });

  it("finds the next run in the schedule's own zone across midnight", () => {
    // Berlin is already Thursday 00:00 at 23:00 UTC; next weekday 09:00 Berlin is Thursday 08:00 UTC.
    expect(nextCronOccurrence("0 9 * * 1-5", "Europe/Berlin", now)).toBe("2026-12-10T08:00:00.000Z");
    expect(nextCronOccurrence("0 9 * * 1-5", "America/New_York", now)).toBe("2026-12-10T14:00:00.000Z");
    expect(nextCronOccurrence("0 9 * * 6", "UTC", now)).toBe("2026-12-12T09:00:00.000Z");
  });

  it("previews the next three runs for the dialog", () => {
    expect(nextRunsPreview("0 9 * * 1-5", "UTC", now)).toBe("Thu, Fri, Mon 09:00");
  });

  it("builds crons from the day toggles", () => {
    expect(cronForDays([1, 2, 3, 4, 5], "09:00")).toBe("0 9 * * 1-5");
    expect(cronForDays([0, 1, 2, 3, 4, 5, 6], "07:30")).toBe("30 7 * * *");
    expect(simpleCron("0 25 * * *")).toBeNull();
  });

  it("labels times relative to today", () => {
    expect(whenLabel("2026-12-10T09:00:00.000Z", now, "UTC")).toBe("Tomorrow 09:00");
    expect(whenLabel("2026-12-09T09:00:00.000Z", now, "UTC")).toBe("Today 09:00");
  });

  it("steps interval schedules forward from the last run and ends one-time ones", () => {
    expect(nextRun({ type: "interval", intervalMs: 3_600_000 }, "UTC", now, "2026-12-09T20:30:00.000Z", "2026-12-01T00:00:00.000Z")).toBe("2026-12-09T22:30:00.000Z");
    expect(nextRun({ type: "once", at: "2026-12-01T00:00:00.000Z" }, "UTC", now, undefined, "2026-11-01T00:00:00.000Z")).toBeNull();
  });
});
