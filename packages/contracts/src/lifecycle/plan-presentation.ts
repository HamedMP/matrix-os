import type { MatrixHostedBillingPlanSlug } from "../billing-catalog.js";

/**
 * What a plan card says beyond the catalog (spec 2792 LC-3, LC-4; Figma L4.1
 * 3183:123715). Prices and RAM come from `billing-catalog.ts`; this adds the
 * agents estimate and the always-on promise. `tests/contracts/pricing-parity`
 * checks both against the site's pricing values.
 */
export interface PlanPresentation {
  agentsEstimate: string;
  alwaysOn: boolean;
  badge?: "Best value";
}

export const PLAN_PRESENTATIONS: Readonly<Record<MatrixHostedBillingPlanSlug, PlanPresentation>> = {
  matrix_starter: { agentsEstimate: "about 1-2 agents", alwaysOn: true },
  matrix_builder: { agentsEstimate: "about 12 agents", alwaysOn: true, badge: "Best value" },
  matrix_max: { agentsEstimate: "about 25 agents", alwaysOn: true },
};

/** The free cloud computer card. The starter credit amount comes from WS-16's campaign, never from here. */
export const FREE_PLAN_PRESENTATION = {
  label: "Free",
  monthlyUsd: 0,
  sleepsAfterHours: 6,
  hostingLabel: "Runs in Europe",
  summary: "Shared · sleeps after 6 h idle · starter AI credit",
  ownMachinesNote: "Your own machines are always free.",
} as const;
