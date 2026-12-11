import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { PLAN_PRESENTATIONS, FREE_PLAN_PRESENTATION } from "@matrix-os/contracts/lifecycle";
import { MATRIX_HOSTED_BILLING_PLANS, MATRIX_LARGE_SHAPE_CONTACT, MATRIX_SOLD_PLAN_SLUGS, MATRIX_STUDIO_V2_MACHINE_PROFILES, resolveMatrixMachineProfile } from "@matrix-os/contracts";

// Spec 2792 LC-3: in-app plan cards and the public pricing page must agree.
// Fault caught: changing a price, RAM or agents estimate in one place only.
const site = JSON.parse(
  readFileSync(new URL("./fixtures/site-pricing.json", import.meta.url), "utf8"),
) as {
  plans: Array<{ slug: string; label: string; monthlyUsd: number; memoryGb: number; agents: string; alwaysOn: boolean }>;
  largeShape: { memoryGb: number; contactOnly: boolean; headline: string };
  free: { monthlyUsd: number; sleepsAfterHours: number; hosting: string };
};

describe("pricing parity with the site", () => {
  it("sells the same plans as the site, and 64 GB only as contact us", () => {
    expect(site.plans.map((plan) => plan.slug)).toEqual([...MATRIX_SOLD_PLAN_SLUGS]);
    expect(site.largeShape).toEqual({ memoryGb: 64, contactOnly: true, headline: MATRIX_LARGE_SHAPE_CONTACT.headline });
  });

  it("matches every sold plan's price, RAM, agents estimate and always-on promise", () => {
    for (const sitePlan of site.plans) {
      const plan = MATRIX_HOSTED_BILLING_PLANS.find((candidate) => candidate.slug === sitePlan.slug);
      const presentation = PLAN_PRESENTATIONS[sitePlan.slug as keyof typeof PLAN_PRESENTATIONS];
      expect(plan, sitePlan.slug).toBeDefined();
      expect(plan?.label).toBe(sitePlan.label);
      expect(plan?.monthlyUsd).toBe(sitePlan.monthlyUsd);
      expect(resolveMatrixMachineProfile(plan!.slug, "region_fsn1", MATRIX_STUDIO_V2_MACHINE_PROFILES)?.memoryGb).toBe(sitePlan.memoryGb);
      expect(resolveMatrixMachineProfile(plan!.slug, "region_ash", MATRIX_STUDIO_V2_MACHINE_PROFILES)?.memoryGb).toBe(sitePlan.memoryGb);
      expect(presentation.agentsEstimate).toBe(sitePlan.agents);
      expect(presentation.alwaysOn).toBe(sitePlan.alwaysOn);
    }
  });

  it("matches the free card", () => {
    expect(FREE_PLAN_PRESENTATION.monthlyUsd).toBe(site.free.monthlyUsd);
    expect(FREE_PLAN_PRESENTATION.sleepsAfterHours).toBe(site.free.sleepsAfterHours);
    expect(FREE_PLAN_PRESENTATION.hostingLabel).toBe(site.free.hosting);
  });
});
