import { describe, expect, it } from "vitest";
import { tolerateSnapshot } from "./api";

// Regression: the dev gateway sent localObservation.state "not_required", the strict contract refused
// the whole snapshot, and Accounts / Agents & providers showed "Couldn't read accounts".
describe("tolerateSnapshot", () => {
  it("reads an unknown observation state as unknown and keeps known ones", () => {
    const value = { revision: 1, accessSources: [
      { id: "a", localObservation: { state: "not_required", checkedAt: "x" } },
      { id: "b", localObservation: { state: "absent" } },
      { id: "c" },
    ] };
    const out = tolerateSnapshot(value) as typeof value;
    expect(out.accessSources[0]!.localObservation).toEqual({ state: "unknown", checkedAt: "x" });
    expect(out.accessSources[1]).toBe(value.accessSources[1]);
    expect(out.accessSources[2]).toBe(value.accessSources[2]);
  });

  it("leaves anything that isn't a snapshot alone", () => {
    expect(tolerateSnapshot(null)).toBeNull();
    expect(tolerateSnapshot({ error: "x" })).toEqual({ error: "x" });
  });
});
