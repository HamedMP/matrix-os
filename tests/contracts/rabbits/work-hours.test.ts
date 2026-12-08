import { describe, expect, it } from "vitest";
import {
  HatchDraftPayloadSchema, MATRIX_RABBIT_LOOK, RabbitPatchRequestSchema, RabbitProfileSchema, RabbitWorkHoursSchema,
} from "../../../packages/contracts/src/rabbits/index.js";

const weekdays = { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", tz: "Europe/Stockholm" };
const pixel = "bot_aaaaaaaaaaaaaaaa";

describe("rabbit working hours (Hatch step 4 \"Works\")", () => {
  it("accepts a weekday range, sorts the days, and allows a day that ends at midnight", () => {
    expect(RabbitWorkHoursSchema.parse(weekdays)).toEqual(weekdays);
    expect(RabbitWorkHoursSchema.parse({ ...weekdays, days: [5, 1, 3] }).days).toEqual([1, 3, 5]);
    expect(RabbitWorkHoursSchema.parse({ days: [0, 1, 2, 3, 4, 5, 6], start: "00:00", end: "24:00", tz: "UTC" }))
      .toEqual({ days: [0, 1, 2, 3, 4, 5, 6], start: "00:00", end: "24:00", tz: "UTC" });
  });

  it.each([
    ["an end at the start", { end: "09:00" }],
    ["an end before the start (no overnight span)", { start: "22:00", end: "06:00" }],
    ["a start at midnight's end", { start: "24:00", end: "24:00" }],
    ["a time that is not HH:MM", { start: "9:00" }],
    ["a time past the day", { end: "25:00" }],
    ["an unknown time zone", { tz: "Mars/Olympus" }],
    ["a UTC offset instead of a zone name", { tz: "+01:00" }],
    ["a zone abbreviation", { tz: "CET" }],
    ["a zone name longer than any real one", { tz: `Europe/${"x".repeat(64)}` }],
    ["a repeated day", { days: [1, 1, 2] }],
    ["more than seven days", { days: [0, 1, 2, 3, 4, 5, 6, 0] }],
    ["no days", { days: [] }],
    ["a day past Saturday", { days: [7] }],
    ["a fractional day", { days: [1.5] }],
    ["an unknown key", { note: "always" }],
  ])("refuses %s", (_name, change) => {
    expect(RabbitWorkHoursSchema.safeParse({ ...weekdays, ...change }).success).toBe(false);
  });

  it("is accepted, and cleared with null, by the Hatch draft and the profile patch", () => {
    expect(HatchDraftPayloadSchema.parse({ workHours: weekdays })).toEqual({ workHours: weekdays });
    expect(HatchDraftPayloadSchema.parse({ workHours: null })).toEqual({ workHours: null });
    expect(RabbitPatchRequestSchema.parse({ baseRevision: 1, workHours: weekdays })).toEqual({ baseRevision: 1, workHours: weekdays });
    expect(RabbitPatchRequestSchema.parse({ baseRevision: 1, workHours: null })).toEqual({ baseRevision: 1, workHours: null });
    expect(HatchDraftPayloadSchema.safeParse({ workHours: { ...weekdays, end: "08:00" } }).success).toBe(false);
    expect(RabbitPatchRequestSchema.safeParse({ baseRevision: 1, workHours: { ...weekdays, tz: "Nowhere/Land" } }).success).toBe(false);
  });
});

describe("who a rabbit reports to (Hatch step 4 \"Reports to\")", () => {
  it("is a person or a rabbit on the Hatch draft and the profile patch, and null clears it", () => {
    const person = { kind: "person", ref: "Sam in design" };
    const rabbit = { kind: "rabbit", ref: pixel };
    expect(HatchDraftPayloadSchema.parse({ reportsTo: person })).toEqual({ reportsTo: person });
    expect(HatchDraftPayloadSchema.parse({ reportsTo: rabbit })).toEqual({ reportsTo: rabbit });
    expect(HatchDraftPayloadSchema.parse({ reportsTo: null })).toEqual({ reportsTo: null });
    expect(RabbitPatchRequestSchema.parse({ baseRevision: 1, reportsTo: { kind: "person", ref: "  Sam  " } }))
      .toEqual({ baseRevision: 1, reportsTo: { kind: "person", ref: "Sam" } });
    expect(RabbitPatchRequestSchema.parse({ baseRevision: 1, reportsTo: null })).toEqual({ baseRevision: 1, reportsTo: null });
  });

  it.each([
    { kind: "person", ref: "" }, { kind: "person", ref: "x".repeat(81) }, { kind: "rabbit", ref: "pixel" },
    { kind: "channel", ref: "#design" }, { kind: "person", ref: "Sam", email: "sam@example.com" },
  ])("refuses %j", (reportsTo) => {
    expect(HatchDraftPayloadSchema.safeParse({ reportsTo }).success).toBe(false);
    expect(RabbitPatchRequestSchema.safeParse({ baseRevision: 1, reportsTo }).success).toBe(false);
  });
});

describe("the profile's working hours and manager", () => {
  const at = "2026-12-08T12:00:00.000Z";
  const older = {
    rabbitId: pixel, handle: "pixel", name: "Pixel", career: "Assistant",
    isMatrixRabbit: false, scope: "personal", look: MATRIX_RABBIT_LOOK,
    status: { state: "idle", asOf: at }, home: { computerId: null, label: "Matrix", kind: "matrix" },
    today: { kind: "unknown" }, revision: 1, createdAt: at, updatedAt: at,
    pronouns: null, purpose: null, aspirations: [], traitChips: [],
    sliders: { careful_bold: 50, concise_thorough: 50, asks_does: 50, formal_casual: 50 },
    autonomy: "ask_risky", actionOverrides: {}, pausedUntil: null,
  };

  it("reads as no limit and no manager from a gateway that predates them", () => {
    expect(RabbitProfileSchema.parse(older)).toMatchObject({ workHours: null, reportsTo: null });
  });

  it("carries both when the gateway sends them", () => {
    const reportsTo = { kind: "rabbit", ref: "bot_bbbbbbbbbbbbbbbb" };
    expect(RabbitProfileSchema.parse({ ...older, workHours: weekdays, reportsTo })).toMatchObject({ workHours: weekdays, reportsTo });
  });
});
