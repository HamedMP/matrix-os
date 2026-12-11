import { describe, expect, it } from "vitest";

import {
  MATRIX_HOSTED_BILLING_PLANS,
  MATRIX_HOSTED_BILLING_REGIONS,
  MATRIX_SOLD_PLAN_SLUGS,
  MATRIX_STUDIO_V2_MACHINE_PROFILES,
  matrixServerTypesForPlan,
  resolveMatrixMachineProfile,
} from "@matrix-os/contracts";
import { getGoldenSnapshotServerProfile } from "../../packages/platform/src/golden-snapshot-activation.js";
import { loadRuntimeCatalog, resolveServerType } from "../../packages/platform/src/billing.js";

// Studio v2 (spec 2792 LC-3): Builder is 32 GB and Max is 64 GB in every
// region, sold where MATRIX_RUNTIME_CATALOG=studio-v2 (infrastructure config).
// Hamed 2026-12-08: Builder is a VM on Matrix bare metal and never overflows
// to Hetzner (full metal = waitlist). There is no Max plan: 64 GB is contact
// us / waitlist, its metal shape kept dark. Faults caught: Builder sold onto
// Hetzner, Max offered by a picker, a 64 GB overflow machine sold at a loss.
// Faults caught: new shapes sold without that config, a region keeping 16/24 GB under Studio v2,
// a machine on either catalog losing its recovery profile.
describe("Studio v2 hosted machine shapes", () => {
  it("puts Builder (32 GB) on bare metal in all five regions, with no Hetzner overflow; 64 GB stays a dark metal shape", () => {
    for (const region of MATRIX_HOSTED_BILLING_REGIONS) {
      expect(resolveMatrixMachineProfile("matrix_builder", region.slug, MATRIX_STUDIO_V2_MACHINE_PROFILES)).toMatchObject({
        serverType: "metal", vcpus: 8, memoryGb: 32, diskGb: 240, overflow: null,
      });
      expect(resolveMatrixMachineProfile("matrix_max", region.slug, MATRIX_STUDIO_V2_MACHINE_PROFILES)).toMatchObject({
        serverType: "metal", memoryGb: 64, overflow: null,
      });
      expect(resolveMatrixMachineProfile("matrix_starter", region.slug, MATRIX_STUDIO_V2_MACHINE_PROFILES)?.serverType).not.toBe("metal");
      expect(resolveMatrixMachineProfile("matrix_starter", region.slug, MATRIX_STUDIO_V2_MACHINE_PROFILES)?.memoryGb).toBe(4);
    }
    expect(MATRIX_HOSTED_BILLING_PLANS.map((plan) => plan.monthlyUsd)).toEqual([20, 100, 200]);
    expect(MATRIX_SOLD_PLAN_SLUGS).toEqual(["matrix_starter", "matrix_builder"]);
  });

  it("sells the new shapes only where the deployment selects the Studio v2 catalog", () => {
    expect(resolveServerType(loadRuntimeCatalog({}), "builder", "region_fsn1")).toBe("cpx42");
    expect(resolveServerType(loadRuntimeCatalog({ MATRIX_FLAGS: "all" }), "max", "region_ash")).toBe("cpx41");
    expect(resolveServerType(loadRuntimeCatalog({ MATRIX_RUNTIME_CATALOG: "studio-v2" }), "builder", "region_fsn1")).toBe("metal");
    expect(resolveServerType(loadRuntimeCatalog({ MATRIX_RUNTIME_CATALOG: "studio-v2" }), "max", "region_ash")).toBe("metal");
  });

  it("accepts today's Hetzner shape and the overflow shape for a plan, never the metal marker, and recovers both", () => {
    expect(matrixServerTypesForPlan("matrix_builder", "region_fsn1")).toEqual(["cpx42"]);
    expect(matrixServerTypesForPlan("matrix_max", "region_hil")).toEqual(["cpx41"]);
    for (const [type, diskGb] of [["cpx42", 320], ["cpx52", 480], ["cpx31", 160], ["cpx41", 240], ["ccx33", 240], ["ccx43", 360]] as const) {
      expect(getGoldenSnapshotServerProfile(type)).toEqual({ architecture: "x86", diskGb });
    }
  });
});
