// Outcome: Studio Schedules (3e.2) and Simple Automations (31.2) say when a schedule runs the same
// way, from one shared schedule model. Faults detected: weekday ranges, single days and every-day
// crons described wrongly, a compact table cell that drifts from the Simple sentence, and an
// event trigger or unusual cron shown as raw syntax instead of plain words or a safe fallback.
import { describe, expect, it } from "vitest";
import { describeTrigger } from "../../../packages/ui/src/schedules/describe-trigger.js";

const cron = (expr: string) => ({ kind: "cron" as const, expr, tz: "Europe/Berlin" });

describe("describeTrigger", () => {
  it("describes weekly crons compactly for the Schedules table (Figma 3e.2)", () => {
    expect(describeTrigger(cron("0 9 * * 1-5"), "compact")).toBe("Weekdays 09:00");
    expect(describeTrigger(cron("30 7 * * *"), "compact")).toBe("Every day 07:30");
    expect(describeTrigger(cron("0 15 * * 5"), "compact")).toBe("Fridays 15:00");
    expect(describeTrigger(cron("30 8 * * 1-5"), "compact")).toBe("Weekdays 08:30");
    expect(describeTrigger(cron("0 2 * * *"), "compact")).toBe("Every day 02:00");
  });

  it("describes the same crons as a sentence for Simple mode (Figma 31.2)", () => {
    expect(describeTrigger(cron("30 9 * * 1"), "sentence")).toBe("Every Monday at 09:30");
    expect(describeTrigger(cron("0 9 * * 1-5"), "sentence")).toBe("Every weekday at 09:00");
    expect(describeTrigger(cron("0 2 * * *"), "sentence")).toBe("Every day at 02:00");
  });

  it("uses plain words for events and intervals, and a safe fallback for unusual crons", () => {
    expect(describeTrigger({ kind: "event", source: "email", description: "When an invoice arrives by email" }, "sentence")).toBe("When an invoice arrives by email");
    expect(describeTrigger({ kind: "interval", everyMs: 3_600_000 }, "compact")).toBe("Every hour");
    expect(describeTrigger({ kind: "interval", everyMs: 6 * 3_600_000 }, "sentence")).toBe("Every 6 hours");
    expect(describeTrigger(cron("*/15 9-17 1 * *"), "compact")).toBe("Custom schedule");
  });

  it("names the zone when a schedule runs in another zone than the viewer's", () => {
    expect(describeTrigger({ kind: "cron", expr: "0 9 * * 1-5", tz: "UTC" }, "compact", "Europe/Berlin")).toBe("Weekdays 09:00 UTC");
    expect(describeTrigger({ kind: "cron", expr: "30 7 * * *", tz: "America/New_York" }, "sentence", "Europe/Berlin")).toBe("Every day at 07:30 New York");
    expect(describeTrigger({ kind: "cron", expr: "0 9 * * 1-5", tz: "Europe/Berlin" }, "compact", "Europe/Berlin")).toBe("Weekdays 09:00");
  });
});
