import { describe, expect, it } from "vitest";
import { daysUntil, nextOccurrence, reminderInstants, turnsAge } from "../../../../home/apps/birthdays/src/model";

describe("birthdays model", () => {
  it("finds the next occurrence, including Feb 29 in common years", () => {
    expect(nextOccurrence(12, 19, "2026-12-08")).toBe("2026-12-19");
    expect(nextOccurrence(1, 23, "2026-12-08")).toBe("2027-01-23");
    expect(nextOccurrence(12, 8, "2026-12-08")).toBe("2026-12-08");
    expect(nextOccurrence(2, 29, "2026-12-08")).toBe("2027-02-28");
    expect(nextOccurrence(2, 29, "2027-12-08")).toBe("2028-02-29");
    expect(daysUntil("2026-12-19", "2026-12-08")).toBe(11);
    expect(turnsAge(1995, "2026-12-19")).toBe(31);
    expect(turnsAge(null, "2026-12-19")).toBeNull();
  });

  it("reminds 2 weeks, 2 days and on the day at 09:00 local, across DST", () => {
    // Berlin: CET (+1) in winter, CEST (+2) from 29 Mar 2026.
    const at = reminderInstants("2026-04-03", { twoWeeks: true, twoDays: true, onDay: true }, "Europe/Berlin");
    expect(at).toEqual([
      { kind: "twoWeeks", at: "2026-03-20T08:00:00.000Z" },
      { kind: "twoDays", at: "2026-04-01T07:00:00.000Z" },
      { kind: "onDay", at: "2026-04-03T07:00:00.000Z" },
    ]);
    expect(reminderInstants("2026-04-03", { twoWeeks: false, twoDays: false, onDay: true }, "America/New_York")).toEqual([
      { kind: "onDay", at: "2026-04-03T13:00:00.000Z" },
    ]);
  });
});
