// What the paywall does after a purchase or a Restore (Figma section 6). Pure.
import type { MatrixBillingStatusV3 } from "@matrix-os/contracts";
import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";

import type { AppStorePurchaseOutcome } from "./purchase";
import type { AppStoreRestoreOutcome } from "./restore";

/** A full screen in place of 6.1. */
export type PaywallScreen =
  /**
   * 6.3: StoreKit has not finished the purchase (Ask to Buy, the bank, or no
   * answer yet); the listener confirms it when Apple does. `late` once the
   * paywall stopped asking.
   */
  | { kind: "waiting"; late?: boolean }
  /** 6.4: Apple charged and our server has not confirmed yet. `late` once the paywall stopped asking. */
  | { kind: "confirming"; late?: boolean }

  /** 6.5: nothing was charged. `message` replaces the generic body. */
  | { kind: "failed"; message?: string }
  /** 6.5 when StoreKit's error can't tell whether Apple charged: a late charge is applied on its own. */
  | { kind: "unclear" }
  /** 6.6b: the purchase belongs to another Matrix account. */
  | { kind: "linked-elsewhere" }
  /** 6.7a: the plans could not be loaded. */
  | { kind: "plans-unavailable" }
  /** 6.7b: this account cannot buy in the app right now. */
  | { kind: "purchases-off" }
  /** 6.8: the account is billed on the web (a plan or an open checkout); nothing to buy here. */
  | { kind: "billed-elsewhere" }
  /** Apple charged and the server refused: support sorts it out (spec: Idempotency). */
  | { kind: "needs-support" }
  /** Apple's purchase has no Matrix account yet: Restore claims it. */
  | { kind: "needs-restore" }
  /** The owner's paused computer matches no plan for sale, so 6.1 has nothing it could deliver. */
  | { kind: "no-plan-fits" };

/** An iOS alert over 6.1 (6.6a and the other short answers). */
export type PaywallAlert = { kind: "alert"; title: string; message: string };

/**
 * The plan may now be the owner's. The paywall builds the computer only once
 * billing status shows a live App Store plan for this account; otherwise it
 * shows `otherwise`. StoreKit's answer alone never starts a build: a
 * downgrade it schedules, or a Restore it counts, can belong to another
 * account or bring no plan at all.
 */
export type CheckPlanStep = { kind: "check-plan"; otherwise: { kind: "show"; screen: PaywallScreen } | PaywallAlert };

export type PaywallStep =
  /** Back to 6.1 with no message (a cancelled sheet). */
  | { kind: "stay" }
  | CheckPlanStep
  /**
   * The server would not sell, or did not answer, before Apple was asked:
   * 6.7b when status says this account can no longer buy in the app,
   * otherwise 6.5.
   */
  | { kind: "check-offer" }
  | { kind: "show"; screen: PaywallScreen };

export type RestoreStep =
  /** Nothing changed (the owner said no to linking a purchase): the screen stays as it was. */
  | { kind: "stay" }
  | CheckPlanStep
  | { kind: "show"; screen: PaywallScreen }
  | PaywallAlert;

/**
 * 6.3's words, and Billing's for the same wait. StoreKit 2 reports Ask to
 * Buy, a bank check and a purchase it has not answered yet the same way, so
 * the copy names none of them.
 */
export const PENDING_PURCHASE_COPY = {
  title: "Purchase pending",
  body: "The App Store hasn’t finished this purchase yet. If it needs approval, from a family organizer or your bank, it goes through once it’s approved.",
} as const;

/**
 * 6.5's words, and Billing's, when StoreKit's error can't tell whether Apple
 * charged. The intent stays held and a late charge is applied without the
 * owner, so neither "you haven't been charged" nor "you were charged" is true.
 */
export const UNCLEAR_PURCHASE_COPY = {
  title: "We couldn’t confirm your purchase",
  plan: "If Apple charged you, your plan will start on its own. If not, you can try again.",
  credit: "If Apple charged you, your credit will be added on its own. If not, you can try again.",
} as const;

/**
 * 6.8: true for a plan Stripe bills and for a web checkout still open with no
 * plan yet. No link and no call to pay on the web (guideline 3.1.1).
 */
/**
 * 6.6b. The subscription may be linked to an account that was deleted, which
 * no one can sign in to, so support is the other way out.
 */
export const LINKED_ELSEWHERE_COPY = {
  title: "This App Store subscription belongs to another Matrix account",
  body: "Sign in with that account to use it, or contact support.",
} as const;

export const BILLED_ON_WEB_COPY = {
  title: "This account is billed on the web",
  body: "Plans for this account can’t be bought or changed in this app.",
} as const;

/** No plan for sale fits the computer the owner already has, or its size is unknown. */
export const NO_PLAN_FITS_COPY = {
  title: "We can’t match a plan to your computer",
  body: "None of the plans here fit the computer you already have. Contact support and we’ll help you subscribe again.",
} as const;

/** Another device, or this one before a reinstall, holds the account's one plan purchase (intent-reservation.ts). */
export const PURCHASE_IN_PROGRESS_MESSAGE =
  "Another plan purchase for this account is still in progress, maybe on another device. You haven’t been charged. Try again once it finishes.";

/** 6.1's Free card while this device's plan purchase is outstanding: the server refuses Free until it ends. */
export const FREE_WHILE_PURCHASE_PENDING = "Not available while your plan purchase is pending";

/** `capacity_unavailable` for a computer that already exists: no plan moves it, so no other region helps. */
export const NOT_SOLD_WHERE_COMPUTER_RUNS = "This plan isn’t available where your computer runs right now. Try again later.";

const REFUSAL_MESSAGES: Partial<Record<string, string>> = {
  purchase_in_progress: PURCHASE_IN_PROGRESS_MESSAGE,
  capacity_unavailable: "That region is full right now. Pick another region, or try again later.",
  rate_limited: "You’ve tried a few times. Wait a few minutes, then try again.",
  free_upgrade_unavailable: FREE_PLAN_COPY.morePlans,
};

/** `existingComputer`: the plan brings back a paused computer, whose region the owner cannot change. */
export function afterPurchase(outcome: AppStorePurchaseOutcome, { existingComputer = false }: { existingComputer?: boolean } = {}): PaywallStep {
  switch (outcome.kind) {
    case "completed":
      // Apple charged and the server said yes; status catches up in seconds.
      return checkPlan(show({ kind: "confirming" }));
    case "scheduled":
      // A plan change on this Apple ID's subscription: when this account has no
      // live plan, the subscription is another account's.
      return checkPlan(show({ kind: "linked-elsewhere" }));
    case "awaiting_approval":
      return show({ kind: "waiting" });
    case "confirming":
      return show({ kind: "confirming" });
    case "needs_restore":
      return show({ kind: "needs-restore" });
    case "cancelled":
      return { kind: "stay" };
    case "failed":
      return show({ kind: "failed" });
    case "unclear":
      return show({ kind: "unclear" });
    case "unavailable":
      return show({ kind: "purchases-off" });
    case "refused":
      return afterRefusal(outcome.code, outcome.charged, existingComputer);
  }
}

function afterRefusal(code: string, charged: boolean, existingComputer: boolean): PaywallStep {
  if (code === "linked_to_another_account") return show({ kind: "linked-elsewhere" });
  // Apple has the money: "you haven't been charged" would be untrue.
  if (charged) return show({ kind: "needs-support" });
  if (code === "billed_elsewhere") return show({ kind: "billed-elsewhere" });
  // This account already has its App Store plan (bought on another device).
  if (code === "billed_by_app_store") return checkPlan(show({ kind: "failed" }));
  // The rollout flag turned off since 6.1 loaded, or no answer: status tells which.
  if (code === "unavailable") return { kind: "check-offer" };
  const message = existingComputer && code === "capacity_unavailable" ? NOT_SOLD_WHERE_COMPUTER_RUNS : REFUSAL_MESSAGES[code];
  return show(message ? { kind: "failed", message } : { kind: "failed" });
}

export function afterRestore(outcome: AppStoreRestoreOutcome): RestoreStep {
  switch (outcome.kind) {
    case "restored":
      // Apple took a payment this account couldn't take: that comes before anything restored.
      if (outcome.notApplied > 0) return show({ kind: "needs-support" });
      // The server counts credit packs and purchases it holds as restored too.
      if (outcome.restored > 0) return checkPlan(alert("No plan to restore", "This Apple Account has no active Matrix plan for this account."));
      if (outcome.linkedElsewhere > 0) return show({ kind: "linked-elsewhere" });
      // The owner said no to linking a purchase that has no account: nothing changed.
      if (outcome.unclaimed > 0) return { kind: "stay" };
      if (outcome.pending > 0) {
        return alert("Still confirming", "Some purchases are still being confirmed. They finish on their own the next time you open Matrix.");
      }
      return alert("Nothing to restore", "This Apple Account has no Matrix subscription to restore.");
    case "refused":
      if (outcome.code === "linked_to_another_account") return show({ kind: "linked-elsewhere" });
      return alert("Couldn’t restore purchases", "Check your connection, then try again.");
    case "failed":
      return alert("Couldn’t restore purchases", "Check your connection, then try again.");
    case "unavailable":
      return show({ kind: "purchases-off" });
  }
}

function show(screen: PaywallScreen): { kind: "show"; screen: PaywallScreen } {
  return { kind: "show", screen };
}

function alert(title: string, message: string): PaywallAlert {
  return { kind: "alert", title, message };
}

function checkPlan(otherwise: CheckPlanStep["otherwise"]): CheckPlanStep {
  return { kind: "check-plan", otherwise };
}

/**
 * The account's App Store plan as billing status names it:
 * - `live`: it gives the owner a computer (active, a trial, or Apple's grace period);
 * - `payment-paused`: Apple is retrying a failed renewal after the grace
 *   period, and the plan gives no computer until payment is fixed with Apple;
 * - `none`: no App Store plan, or one that ended.
 * `access` alone cannot tell: the free-plan fallback grants access whatever
 * the paid plan says.
 */
export function appStorePlanState(status: MatrixBillingStatusV3 | null): "live" | "payment-paused" | "none" {
  const entitlement = status?.entitlement;
  if (entitlement?.source !== "app_store") return "none";
  if (entitlement.status === "active" || entitlement.status === "trialing") return "live";
  if (entitlement.status === "past_due") return entitlement.appStore?.inGracePeriod ? "live" : "payment-paused";
  return "none";
}

export function hasLiveAppStorePlan(status: MatrixBillingStatusV3 | null): boolean {
  return appStorePlanState(status) === "live";
}
