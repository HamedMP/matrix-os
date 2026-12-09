import { describe, expect, it } from "vitest";
import { scheduleFromForm } from "./NewScheduleDialog";
import { cronUrl } from "./cron-api";

describe("cron routes on another computer", () => {
  it("puts the cron path before the computer's runtime query", () => {
    expect(cronUrl("", "")).toBe("/api/cron");
    expect(cronUrl("/vm/studio-qa?runtime=owned-9a7e0001", "/abc")).toBe("/vm/studio-qa/api/cron/abc?runtime=owned-9a7e0001");
  });
});

const base = { repeat: "weekly" as const, days: [1, 2, 3, 4, 5], at: "09:00", zone: "Europe/Berlin", cron: "", date: "", everyHours: "1" };

describe("New schedule form (3e.3) -> /api/cron", () => {
  it("sends weekly and daily schedules as crons in the chosen time zone", () => {
    expect(scheduleFromForm(base)).toEqual({ type: "cron", cron: "0 9 * * 1-5", timezone: "Europe/Berlin" });
    expect(scheduleFromForm({ ...base, repeat: "daily", at: "07:30" })).toEqual({ type: "cron", cron: "30 7 * * *", timezone: "Europe/Berlin" });
  });

  it("sends hourly as an interval and a one-time run as the instant in that zone", () => {
    expect(scheduleFromForm({ ...base, repeat: "hourly", everyHours: "6" })).toEqual({ type: "interval", intervalMs: 21_600_000 });
    expect(scheduleFromForm({ ...base, repeat: "once", date: "2026-12-12", at: "09:00" })).toEqual({ type: "once", at: "2026-12-12T08:00:00.000Z" });
  });

  it("refuses what the gateway would refuse, in plain words", () => {
    expect(scheduleFromForm({ ...base, days: [] })).toEqual({ error: "Pick at least one day." });
    expect(scheduleFromForm({ ...base, repeat: "cron", cron: "every monday" })).toEqual({ error: "Use five cron fields, like 0 9 * * 1-5." });
    expect(scheduleFromForm({ ...base, zone: "Mars/Olympus" })).toEqual({ error: "Pick a time zone." });
    expect(scheduleFromForm({ ...base, at: "25:00" })).toEqual({ error: "Pick a time like 09:00." });
  });
});
