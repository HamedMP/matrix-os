import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";

const PLAN_NAMES: Record<string, string> = {
  matrix_free: FREE_PLAN_COPY.planName,
  matrix_starter: "Starter",
  matrix_builder: "Builder",
  matrix_max: "Max",
  internal: "Internal",
};

/** The plan's display name; an unknown slug is shown as sent. */
export function billingPlanName(planSlug: string): string {
  return PLAN_NAMES[planSlug] ?? planSlug;
}
