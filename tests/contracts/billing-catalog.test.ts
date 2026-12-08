import { describe, expect, it } from "vitest";

import {
  MATRIX_HOSTED_BILLING_PLANS,
  MATRIX_HOSTED_BILLING_REGIONS,
  closestMatrixRegionSlug,
  getMatrixDeveloperToolPreinstallLimit,
  resolveMatrixMachineProfile,
} from "@matrix-os/contracts";

describe("hosted billing catalog", () => {
  it("publishes the monthly Starter, Builder, and Max prices", () => {
    expect(MATRIX_HOSTED_BILLING_PLANS.map((plan) => [plan.slug, plan.monthlyUsd])).toEqual([
      ["matrix_starter", 20],
      ["matrix_builder", 100],
      ["matrix_max", 200],
    ]);
  });

  it("maps every plan to its EU and US Hetzner shape", () => {
    expect(MATRIX_HOSTED_BILLING_REGIONS.map((region) => region.slug)).toEqual([
      "region_fsn1",
      "region_nbg1",
      "region_hel1",
      "region_ash",
      "region_hil",
    ]);
    expect(MATRIX_HOSTED_BILLING_REGIONS.find((region) => region.slug === "region_hel1")).toMatchObject({
      location: "hel1", label: "Helsinki, Finland", countryLabel: "Finland", networkZone: "eu-central",
    });

    expect(resolveMatrixMachineProfile("matrix_starter", "region_fsn1")).toMatchObject({
      serverType: "cpx22", vcpus: 2, memoryGb: 4, diskGb: 80,
    });
    expect(resolveMatrixMachineProfile("matrix_builder", "region_nbg1")).toMatchObject({
      serverType: "ccx33", vcpus: 8, memoryGb: 32, diskGb: 240,
    });
    expect(resolveMatrixMachineProfile("matrix_max", "region_fsn1")).toMatchObject({
      serverType: "ccx43", vcpus: 16, memoryGb: 64, diskGb: 360,
    });
    expect(resolveMatrixMachineProfile("matrix_starter", "region_hel1")).toMatchObject({ serverType: "cpx22" });
    expect(resolveMatrixMachineProfile("matrix_builder", "region_hel1")).toMatchObject({ serverType: "ccx33" });
    expect(resolveMatrixMachineProfile("matrix_max", "region_hel1")).toMatchObject({ serverType: "ccx43" });
    expect(resolveMatrixMachineProfile("matrix_starter", "region_ash")).toMatchObject({
      serverType: "cpx21", vcpus: 3, memoryGb: 4, diskGb: 80,
    });
    expect(resolveMatrixMachineProfile("matrix_builder", "region_hil")).toMatchObject({
      serverType: "ccx33", vcpus: 8, memoryGb: 32, diskGb: 240,
    });
    expect(resolveMatrixMachineProfile("matrix_max", "region_ash")).toMatchObject({
      serverType: "ccx43", vcpus: 16, memoryGb: 64, diskGb: 360,
    });
  });

  it("chooses the nearest regional site from an IANA timezone with a deterministic fallback", () => {
    expect(closestMatrixRegionSlug("America/Los_Angeles")).toBe("region_hil");
    expect(closestMatrixRegionSlug("America/New_York")).toBe("region_ash");
    expect(closestMatrixRegionSlug("Europe/Berlin")).toBe("region_fsn1");
    expect(closestMatrixRegionSlug("Europe/Paris")).toBe("region_nbg1");
    expect(closestMatrixRegionSlug("Asia/Tokyo")).toBe("region_hil");
    expect(closestMatrixRegionSlug(undefined)).toBe("region_fsn1");
  });

  it("suggests Helsinki only for Finnish timezones", () => {
    expect(closestMatrixRegionSlug("Europe/Helsinki")).toBe("region_hel1");
    expect(closestMatrixRegionSlug(" Europe/Mariehamn ")).toBe("region_hel1");
    expect(closestMatrixRegionSlug("Europe/Tallinn")).toBe("region_nbg1");
    expect(closestMatrixRegionSlug("Europe/Stockholm")).toBe("region_fsn1");
  });

  it("limits only CPX22 to one preinstalled developer tool", () => {
    expect(getMatrixDeveloperToolPreinstallLimit("cpx22")).toBe(1);
    expect(getMatrixDeveloperToolPreinstallLimit("CPX22")).toBe(1);
    expect(getMatrixDeveloperToolPreinstallLimit("cpx21")).toBeNull();
    expect(getMatrixDeveloperToolPreinstallLimit("cpx42")).toBeNull();
  });
});
