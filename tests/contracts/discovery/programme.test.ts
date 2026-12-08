import { describe, expect, it } from "vitest";
import {
  CreateProgrammeRequestSchema,
  UpdateProgrammeRequestSchema,
  ProgrammeIdSchema,
  programmeWeek,
  discoveryErrorMessage,
  DISCOVERY_ERROR_COPY,
} from "../../../packages/contracts/src/discovery/index.js";

const valid = { title: "Finance ops discovery", purpose: "", teams: ["Finance", "Operations"], weeks: 6 };

describe("programme contracts", () => {
  it("accepts a 1-26 week plan with unique teams and rejects the bounds outside it", () => {
    expect(CreateProgrammeRequestSchema.parse(valid).weeks).toBe(6);
    expect(CreateProgrammeRequestSchema.safeParse({ ...valid, weeks: 0 }).success).toBe(false);
    expect(CreateProgrammeRequestSchema.safeParse({ ...valid, weeks: 27 }).success).toBe(false);
    expect(CreateProgrammeRequestSchema.safeParse({ ...valid, teams: [] }).success).toBe(false);
    expect(CreateProgrammeRequestSchema.safeParse({ ...valid, teams: ["Finance", "finance"] }).success).toBe(false);
    expect(CreateProgrammeRequestSchema.safeParse({ ...valid, teams: Array.from({ length: 21 }, (_, i) => `T${i}`) }).success).toBe(false);
    expect(CreateProgrammeRequestSchema.safeParse({ ...valid, title: " " }).success).toBe(false);
    expect(CreateProgrammeRequestSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });

  it("requires a base revision and at least one change for an update", () => {
    expect(UpdateProgrammeRequestSchema.safeParse({ baseRevision: 1 }).success).toBe(false);
    expect(UpdateProgrammeRequestSchema.safeParse({ title: "x" }).success).toBe(false);
    expect(UpdateProgrammeRequestSchema.safeParse({ baseRevision: 2, title: "x" }).success).toBe(true);
  });

  it("only accepts prefixed random ids", () => {
    expect(ProgrammeIdSchema.safeParse("dpg_abcdefghijklmnopqrstuvwxyz").success).toBe(true);
    expect(ProgrammeIdSchema.safeParse("dpg_../../etc").success).toBe(false);
    expect(ProgrammeIdSchema.safeParse("div_abcdefghijklmnopqrstuvwxyz").success).toBe(false);
  });

  it("computes the programme week clamped to the plan", () => {
    const start = "2026-12-01T00:00:00.000Z";
    expect(programmeWeek(start, 6, new Date("2026-12-01T10:00:00Z"))).toBe(1);
    expect(programmeWeek(start, 6, new Date("2026-12-15T00:00:00Z"))).toBe(3);
    expect(programmeWeek(start, 6, new Date("2027-06-01T00:00:00Z"))).toBe(6);
    expect(programmeWeek(start, 6, new Date("2026-11-01T00:00:00Z"))).toBe(1);
  });

  it("maps unknown error codes to generic copy", () => {
    expect(discoveryErrorMessage("revision_conflict")).toBe(DISCOVERY_ERROR_COPY.revision_conflict);
    expect(discoveryErrorMessage("pg: relation does not exist")).toBe(DISCOVERY_ERROR_COPY.server_error);
    expect(discoveryErrorMessage(undefined)).toBe(DISCOVERY_ERROR_COPY.server_error);
  });
});
