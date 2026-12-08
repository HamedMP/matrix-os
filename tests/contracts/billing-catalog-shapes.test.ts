import { describe, expect, it } from "vitest";

import {
  MATRIX_HOSTED_BILLING_PLANS,
  MATRIX_HOSTED_BILLING_REGIONS,
  resolveMatrixMachineProfile,
} from "@matrix-os/contracts";
import { getGoldenSnapshotServerProfile } from "../../packages/platform/src/golden-snapshot-activation.js";

// Studio v2 (spec 2792 LC-3): Builder is 32 GB and Max is 64 GB in every region.
// Fault caught: a region silently keeping the old 16/24 GB shape, or a retired
// shape losing its recovery profile so an existing machine cannot be rebuilt.
describe("Studio v2 hosted machine shapes", () => {
  it("resolves Builder to CCX33 (32 GB) and Max to CCX43 (64 GB) in all five regions", () => {
    for (const region of MATRIX_HOSTED_BILLING_REGIONS) {
      expect(resolveMatrixMachineProfile("matrix_builder", region.slug)).toMatchObject({
        serverType: "ccx33", vcpus: 8, memoryGb: 32, diskGb: 240,
      });
      expect(resolveMatrixMachineProfile("matrix_max", region.slug)).toMatchObject({
        serverType: "ccx43", vcpus: 16, memoryGb: 64, diskGb: 360,
      });
    }
  });

  it("keeps Starter at 4 GB and the published prices", () => {
    expect(MATRIX_HOSTED_BILLING_PLANS.map((plan) => [plan.slug, plan.monthlyUsd])).toEqual([
      ["matrix_starter", 20], ["matrix_builder", 100], ["matrix_max", 200],
    ]);
    for (const region of MATRIX_HOSTED_BILLING_REGIONS) {
      expect(resolveMatrixMachineProfile("matrix_starter", region.slug)?.memoryGb).toBe(4);
    }
  });

  it("still recovers machines recorded on the retired Builder and Max shapes", () => {
    expect(getGoldenSnapshotServerProfile("cpx42")).toEqual({ architecture: "x86", diskGb: 320 });
    expect(getGoldenSnapshotServerProfile("cpx52")).toEqual({ architecture: "x86", diskGb: 480 });
    expect(getGoldenSnapshotServerProfile("cpx31")).toEqual({ architecture: "x86", diskGb: 160 });
    expect(getGoldenSnapshotServerProfile("cpx41")).toEqual({ architecture: "x86", diskGb: 240 });
    expect(getGoldenSnapshotServerProfile("ccx33")).toEqual({ architecture: "x86", diskGb: 240 });
    expect(getGoldenSnapshotServerProfile("ccx43")).toEqual({ architecture: "x86", diskGb: 360 });
  });
});
