// Which journey gate screen (Figma "Free computer" and "Errors and recovery")
// a journey answer shows. Pure, so every phase is covered by plain tests.
import { PROVISION_START_MESSAGES, type JourneyFetchResult } from "./journey";

export type JourneyScreen =
  | { kind: "sign-in-again" }
  | { kind: "unreachable" }
  | { kind: "invite-only" }
  | { kind: "no-plan" }
  | { kind: "choose-plan"; plansUrl?: string }
  | { kind: "settling" }
  | { kind: "settling-delayed" }
  | { kind: "set-up"; error?: string }
  | { kind: "capacity" }
  | { kind: "finish-on-web" }
  | { kind: "building" }
  | { kind: "setup-failed"; error?: string }
  | { kind: "needs-attention" }
  | { kind: "connecting" };

export type JourneyScreenOptions = {
  /** Fixed copy for the last refused build start, if any. */
  setupError: string | null;
  /** Whether this build may link to plans outside the app (see `store-policy`). */
  planLinks: boolean;
};

/** A start refused because the free plan is full has a screen of its own (3.4). */
function startRefusal(setupError: string | null): { capacity: boolean; error?: string } {
  if (setupError === PROVISION_START_MESSAGES.capacityFull) return { capacity: true };
  return setupError ? { capacity: false, error: setupError } : { capacity: false };
}

export function journeyScreen(result: JourneyFetchResult, { setupError, planLinks }: JourneyScreenOptions): JourneyScreen {
  if (result.status === "unauthorized") return { kind: "sign-in-again" };
  if (result.status === "unreachable") return { kind: "unreachable" };

  const { journey } = result;
  const refusal = startRefusal(setupError);
  switch (journey.phase) {
    case "account_required":
      return { kind: "sign-in-again" };
    case "plan_required":
      if (journey.freePlan?.status === "invite_required") return { kind: "invite-only" };
      return planLinks ? { kind: "choose-plan", plansUrl: journey.nextAction.url } : { kind: "no-plan" };
    case "payment_settling":
      return journey.settling?.delayed ? { kind: "settling-delayed" } : { kind: "settling" };
    case "install_choices_required":
      // Only a free start can be made from the app; a paid plan's install
      // choices are made on the web.
      if (journey.nextAction.kind !== "start_provision") return { kind: "finish-on-web" };
      if (refusal.capacity) return { kind: "capacity" };
      return refusal.error ? { kind: "set-up", error: refusal.error } : { kind: "set-up" };
    case "provisioning":
      return { kind: "building" };
    case "provisioning_failed":
      if (!journey.failure?.retryable) return { kind: "needs-attention" };
      if (refusal.capacity) return { kind: "capacity" };
      return refusal.error ? { kind: "setup-failed", error: refusal.error } : { kind: "setup-failed" };
    default:
      // first_run / ready: the caller is opening the computer.
      return { kind: "connecting" };
  }
}

/**
 * Deletion needs a session that resolves to an account, so it is offered once
 * the platform has answered for one (App Store Guideline 5.1.1(v)).
 */
export function canDeleteAccountFrom(result: JourneyFetchResult): boolean {
  return result.status === "ok" && result.journey.phase !== "account_required";
}
