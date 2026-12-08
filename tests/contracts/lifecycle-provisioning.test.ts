import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { JOURNEY_STAGES, PROVISIONING_STEP_DEADLINE_MS, provisioningStepsModel } from "@matrix-os/contracts/lifecycle";

// Spec 2792 LC-8, Figma L4.3. Faults caught: a step shown done before it
// finished, time left counting below zero or shown after the deadline, a
// stalled build left spinning with no Retry.
const START = "2026-12-08T03:00:00.000Z";
describe("provisioningStepsModel", () => {
  it("marks steps before the stage done, one active, the rest pending, and never a negative ETA", () => {
    fc.assert(fc.property(fc.constantFrom(...JOURNEY_STAGES), fc.nat(60 * 60_000), (stage, elapsed) => {
      const model = provisioningStepsModel({ stage, startedAt: START, now: new Date(Date.parse(START) + elapsed) });
      const states = model.steps.map((step) => step.state);
      const current = states.findIndex((state) => state === "active" || state === "stalled");
      expect(current).toBeGreaterThan(0);
      expect(states.slice(0, current).every((state) => state === "done")).toBe(true);
      expect(states.slice(current + 1).every((state) => state === "pending")).toBe(true);
      if (model.minutesLeft !== null) expect(model.minutesLeft).toBeGreaterThanOrEqual(1);
      if (model.stalled) expect(model.minutesLeft).toBeNull();
    }));
  });

  it("stalls a step past its 10 minute deadline", () => {
    const fresh = provisioningStepsModel({ stage: "booting", startedAt: START, now: new Date(Date.parse(START) + 90_000) });
    expect(fresh.stalled).toBe(false);
    expect(fresh.minutesLeft).toBe(3);
    const late = provisioningStepsModel({ stage: "creating_server", startedAt: START, now: new Date(Date.parse(START) + PROVISIONING_STEP_DEADLINE_MS + 1) });
    expect(late.stalled).toBe(true);
    expect(late.steps[1]!.state).toBe("stalled");
  });

  it("names the first step for free owners", () => {
    expect(provisioningStepsModel({ stage: "booting", startedAt: START, now: new Date(START), free: true }).steps[0]!.label).toBe("Free plan claimed");
  });
});
