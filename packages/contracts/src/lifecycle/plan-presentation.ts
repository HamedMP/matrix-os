import type { MatrixHostedBillingPlanSlug } from "../billing-catalog.js";
import { FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2 } from "../free-plan-copy.js";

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

/**
 * The Free card's one-line summary for an idle threshold. The platform sends
 * the sleeper's effective value in `GET /billing/offers`, so the card never
 * promises a different threshold from the one in force (spec 2792 LC-4).
 */
export function freePlanCardSummary(idleSleepMinutes: number = FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2): string {
  const minutes = Math.max(1, Math.round(idleSleepMinutes));
  const span = minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
  return `Shared · sleeps after ${span} idle · starter AI credit`;
}

/** The free cloud computer card. The starter credit amount comes from WS-16's campaign, never from here. */
export const FREE_PLAN_PRESENTATION = {
  label: "Free",
  monthlyUsd: 0,
  /** The Studio v2 default; a deployment's own threshold arrives with `/billing/offers`. */
  sleepsAfterHours: FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2 / 60,
  hostingLabel: "Runs in Europe",
  summary: freePlanCardSummary(),
  ownMachinesNote: "Your own machines are always free.",
} as const;
