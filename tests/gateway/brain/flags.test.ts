import { describe, expect, it } from "vitest";
import { createBrainFeatureGate } from "../../../packages/gateway/src/brain/flags.js";

describe("Brain feature gate (WS-2 contract mirror)", () => {
  const gate = (MATRIX_FLAGS?: string) => createBrainFeatureGate({ MATRIX_FLAGS });
  it("is on only when the flag and every parent are on", async () => {
    expect(await gate("studio_v2,studio_v2_brain").isEnabled("studio_v2_brain")).toBe(true);
    expect(await gate("studio_v2_brain").isEnabled("studio_v2_brain")).toBe(false);
    expect(await gate("studio_v2,brain_her").isEnabled("brain_her")).toBe(false);
    expect(await gate("studio_v2,studio_v2_brain,brain_her").isEnabled("brain_her")).toBe(true);
  });
  it("supports all and -name, and fails closed", async () => {
    expect(await gate("all").isEnabled("brain_company")).toBe(true);
    expect(await gate("all,-studio_v2_brain").isEnabled("brain_company")).toBe(false);
    expect(await gate(undefined).isEnabled("studio_v2")).toBe(false);
    expect(await gate("x".repeat(5000)).isEnabled("studio_v2")).toBe(false);
  });
});
