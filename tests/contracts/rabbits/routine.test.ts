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
    "FREQ=WEEKLY;BYDAY=XX", "FREQ=DAILY;UNTIL=20270101T000000Z", "FREQ=DAILY;BYMONTHDAY=15;BYHOUR=9",
    "FREQ=WEEKLY;BYDAY=MO;BYMONTHDAY=1", "FREQ=HOURLY;BYMONTHDAY=3", "FREQ=DAILY;BYDAY=MO",
    // Malformed or out-of-range parts are refused, never coerced (Codex P1).
    "FREQ=MONTHLY;BYMONTHDAY=0", "FREQ=DAILY;BYMINUTE=5,", "FREQ=DAILY;BYHOUR=,9", "FREQ=WEEKLY;BYDAY=MO,", "FREQ=DAILY;BYMINUTE=1.5",
    "FREQ=DAILY;BYHOUR=8=9", "FREQ=DAILY;WKST=INVALID", "FREQ=DAILY;BYHOUR=",
    "FREQ=HOURLY;INTERVAL=0x2", "FREQ=HOURLY;INTERVAL=2e0", "FREQ=DAILY;;BYHOUR=9",
  ])("refuses %s with the user-facing message", (rrule) => {
    expect(() => compileRruleSubset(rrule)).toThrow(RruleUnsupportedError);
    expect(() => compileRruleSubset(rrule)).toThrow("This schedule can't repeat that way yet");
  });
});

describe("cronFiresOn", () => {
  it("reads a reversed numeric range the way the scheduler runs it (node-cron swaps the ends)", () => {
    // Bot routine admission accepts `17-9` (node-cron.validate), and node-cron fires at hours 9..17.
    expect(parseCron("0 17-9 * * *")?.hour).toEqual(new Set([9, 10, 11, 12, 13, 14, 15, 16, 17]));
    expect(cronFiresOn("0 17-9 * * *", "2026-12-08", "UTC")).toHaveLength(9);
    expect(cronFiresOn("0 9 * * 5-1", "2026-12-12", "UTC")).toEqual([]);
    expect(cronFiresOn("0 9 * * 5-1", "2026-12-08", "UTC")).toHaveLength(1);
  });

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

  it("finds the real 02:30 on a half-hour clock change (Lord Howe, 2026-10-04)", () => {
    const fires = cronFiresOn("30 2 * * *", "2026-10-04", "Australia/Lord_Howe");
    expect(fires).toHaveLength(1);
    const local = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Lord_Howe", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(fires[0]!);
    expect(local).toBe("02:30");
  });

  it("reads month and weekday names like the scheduler (node-cron)", () => {
    // 2026-12-07 is a Monday.
    expect(cronFiresOn("0 9 * * MON", "2026-12-07", "UTC")).toHaveLength(1);
    expect(cronFiresOn("0 9 * * mon-fri", "2026-12-12", "UTC")).toEqual([]);
    expect(cronFiresOn("0 9 * DEC *", "2026-12-07", "UTC")).toHaveLength(1);
    expect(cronFiresOn("0 9 * JAN *", "2026-12-07", "UTC")).toEqual([]);
    expect(cronFiresOn("0 9 * * NOPE", "2026-12-07", "UTC")).toEqual([]);
  });

  it("matches day-of-month AND day-of-week like the scheduler (node-cron)", () => {
    // 2026-12-07 is a Monday but not the 1st; 2027-02-01 is a Monday the 1st.
    expect(cronFiresOn("0 9 1 * 1", "2026-12-07", "UTC")).toEqual([]);
    expect(cronFiresOn("0 9 1 * 1", "2026-12-01", "UTC")).toEqual([]);
    expect(cronFiresOn("0 9 1 * 1", "2027-02-01", "UTC")).toHaveLength(1);
    expect(compileRruleSubset("FREQ=DAILY;WKST=MO;BYHOUR=9")).toBe("0 9 * * *");
  });

  it("returns nothing for an invalid expression", () => {
    expect(cronFiresOn("61 * * * *", "2026-12-08", "UTC")).toEqual([]);
  });
});
