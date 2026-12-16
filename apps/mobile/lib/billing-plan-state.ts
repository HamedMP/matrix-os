import type { MatrixBillingStatus } from "@matrix-os/contracts";

/** Why a paid plan no longer stands, as Settings › Billing words it after the plan's name. */
export type LapsedPlanState = "ended" | "cancelled" | "paused";

/** Statuses in which a paid plan still stands, as the platform's billing status counts them. */
const STANDING_STATUSES: readonly string[] = ["active", "trialing", "past_due"];

/**
 * How billing status v1 says a paid plan stopped, or null while it stands (or
 * for the free plan, which Billing shows on its own). A cancelled plan keeps
 * its computer for a short grace period, but the plan itself is over. A plan
 * that still stands but gives no computer (a trial that ended without payment,
 * or a renewal past its grace period) reads as paused. Pure.
 */
export function lapsedPlanState(status: Pick<MatrixBillingStatus, "entitlement" | "access">): LapsedPlanState | null {
  const entitlement = status.entitlement;
  if (!entitlement || entitlement.source === "free") return null;
  if (entitlement.status === "canceled") return "cancelled";
  if (entitlement.status === "ended" || entitlement.status === "none") return "ended";
  if (!STANDING_STATUSES.includes(entitlement.status)) return "paused";
  return status.access.runtimeProxyAllowed ? null : "paused";
}

/**
 * The Current plan line: "Max · ended" once the plan stopped, "Max · monthly"
 * while it stands and has an interval, otherwise the name alone (ENG-800).
 */
export function planDetailLine(planName: string, status: Pick<MatrixBillingStatus, "entitlement" | "access">): string {
  const lapsed = lapsedPlanState(status);
  if (lapsed) return `${planName} · ${lapsed}`;
  const interval = status.entitlement?.billingInterval;
  return interval ? `${planName} · ${interval}` : planName;
}
