import { describe, expect, it } from "vitest";
import { RruleUnsupportedError, compileRruleSubset, cronFiresOn, parseCron } from "../../../packages/contracts/src/rabbits/index.js";

describe("compileRruleSubset (FR-21)", () => {
  it.each([
    ["FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=30", "30 8 * * 1,2,3,4,5"],
    ["FREQ=MINUTELY;INTERVAL=30", "*/30 * * * *"],
    ["FREQ=DAILY;BYHOUR=2;BYMINUTE=0", "0 2 * * *"],
    ["RRULE:FREQ=HOURLY;BYMINUTE=15", "15 * * * *"],
    ["FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9", "0 9 1 * *"],
  ])("compiles %s", (rrule, cron) => {
    expect(compileRruleSubset(rrule)).toBe(cron);
    expect(parseCron(cron)).not.toBeNull();
  });

  it.each([
    "FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1", "FREQ=DAILY;COUNT=5", "FREQ=DAILY;INTERVAL=2", "FREQ=MINUTELY;INTERVAL=7", "FREQ=YEARLY",
    "FREQ=WEEKLY;BYDAY=XX", "FREQ=DAILY;UNTIL=20270101T000000Z",
  ])("refuses %s with the user-facing message", (rrule) => {
    expect(() => compileRruleSubset(rrule)).toThrow(RruleUnsupportedError);
    expect(() => compileRruleSubset(rrule)).toThrow("This schedule can't repeat that way yet");
  });
});

describe("cronFiresOn", () => {
  it("lists weekday 08:30 fires in the owner's time zone", () => {
    const fires = cronFiresOn("30 8 * * 1-5", "2026-12-08", "Europe/Stockholm");
    expect(fires.map((at) => at.toISOString())).toEqual(["2026-12-08T07:30:00.000Z"]);
    expect(cronFiresOn("30 8 * * 1-5", "2026-12-12", "Europe/Stockholm")).toEqual([]);
  });

  it("handles every-30-minutes and a DST day without double counting", () => {
    expect(cronFiresOn("*/30 * * * *", "2026-12-08", "UTC")).toHaveLength(48);
    // Europe/Stockholm falls back on 2026-10-25: 02:00 local happens twice, 25 hours in the day.
    expect(cronFiresOn("0 * * * *", "2026-10-25", "Europe/Stockholm")).toHaveLength(25);
  });

  it("returns nothing for an invalid expression", () => {
    expect(cronFiresOn("61 * * * *", "2026-12-08", "UTC")).toEqual([]);
  });
});
