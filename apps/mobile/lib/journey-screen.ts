// Which journey gate screen (Figma "Free computer" and "Errors and recovery")
// a journey answer shows. Pure, so every phase is covered by plain tests.
import { PROVISION_START_MESSAGES, type JourneyFetchResult } from "./journey";

export type JourneyScreen =
  | { kind: "sign-in-again" }
  | { kind: "unreachable" }
  /** A setup state this build does not know. */
  | { kind: "unknown-state" }
  | { kind: "invite-only" }
  | { kind: "no-plan" }
  | { kind: "choose-plan"; plansUrl?: string }
  | { kind: "settling" }
  | { kind: "settling-delayed" }
  /** `paid`: an App Store plan with no computer yet, not the free plan. */
  | { kind: "set-up"; error?: string; paid?: true }
  /** 6.1's region step: an App Store plan that reached the server without a region. */
  | { kind: "choose-region" }
  | { kind: "capacity" }
  | { kind: "finish-on-web" }
  | { kind: "building" }
  /** A computer that already exists is waking or recovering. */
  | { kind: "starting" }
  | { kind: "setup-failed"; error?: string }
  | { kind: "needs-attention" }
  | { kind: "connecting" };

export type JourneyScreenOptions = {
  /** Fixed copy for the last refused build start, if any. */
  setupError: string | null;
  /** Whether this build may link to plans outside the app (see `store-policy`). */
  planLinks: boolean;
  /** Billing status names an App Store plan: the build to start is the plan's, not a free one. */
  paidPlan?: boolean;
};

/** A start refused because the free plan is full has a screen of its own (3.4). */
function startRefusal(setupError: string | null, paidPlan: boolean): { capacity: boolean; error?: string } {
  // Only the free plan fills up; a paid start refused as busy is just unavailable.
  if (setupError === PROVISION_START_MESSAGES.capacityFull) {
    return paidPlan ? { capacity: false, error: PROVISION_START_MESSAGES.unavailable } : { capacity: true };
  }
  return setupError ? { capacity: false, error: setupError } : { capacity: false };
}

export function journeyScreen(result: JourneyFetchResult, { setupError, planLinks, paidPlan = false }: JourneyScreenOptions): JourneyScreen {
  if (result.status === "unauthorized") return { kind: "sign-in-again" };
  if (result.status === "unreachable") return { kind: "unreachable" };
  if (result.status === "unrecognized") return { kind: "unknown-state" };

  const { journey } = result;
  const refusal = startRefusal(setupError, paidPlan);
  switch (journey.phase) {
    case "account_required":
      return { kind: "sign-in-again" };
    case "plan_required":
      if (journey.freePlan?.status === "invite_required") return { kind: "invite-only" };
      return planLinks ? { kind: "choose-plan", plansUrl: journey.nextAction.url } : { kind: "no-plan" };
    case "payment_settling":
      return journey.settling?.delayed ? { kind: "settling-delayed" } : { kind: "settling" };
    case "install_choices_required": {
      if (journey.nextAction.kind === "choose_region") return { kind: "choose-region" };
      // A free start or an App Store plan's start can be made from the app; a
      // web plan's install choices are made on the web.
      if (journey.nextAction.kind !== "start_provision") return { kind: "finish-on-web" };
      if (refusal.capacity) return { kind: "capacity" };
      const setUp: Extract<JourneyScreen, { kind: "set-up" }> = paidPlan ? { kind: "set-up", paid: true } : { kind: "set-up" };
      return refusal.error ? { ...setUp, error: refusal.error } : setUp;
    }
    case "provisioning":
      // A first build never reaches this stage; the platform sends it only for
      // a paused, waking or recovering computer.
      return journey.progress?.stage === "finalizing" ? { kind: "starting" } : { kind: "building" };
    case "provisioning_failed":
      if (!journey.failure?.retryable) return { kind: "needs-attention" };
      if (refusal.capacity) return { kind: "capacity" };
      return refusal.error ? { kind: "setup-failed", error: refusal.error } : { kind: "setup-failed" };
    case "first_run":
    case "ready":
      // The caller is opening the computer.
      return { kind: "connecting" };
  }
}

/**
 * Deletion needs a session that resolves to an account, so it is offered once
 * the platform has answered for one (App Store Guideline 5.1.1(v)).
 */
export function canDeleteAccountFrom(result: JourneyFetchResult): boolean {
  // Matrix answered this session, so an outdated build still offers it.
  if (result.status === "unrecognized") return true;
  return result.status === "ok" && result.journey.phase !== "account_required";
}
