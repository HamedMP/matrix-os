// What Settings › Billing shows an owner on iOS (Figma 6.8 and 7.1–7.7,
// spec 2796 J8–J12 and J14), from billing status v3 and StoreKit's prices. Pure.
import {
  MATRIX_APP_STORE_CREDIT_PRODUCTS,
  MATRIX_APP_STORE_PLAN_PRODUCTS,
  MATRIX_HOSTED_BILLING_PLANS,
  type MatrixAppStoreCreditPack,
  type MatrixBillingStatusV3,
  type MatrixHostedBillingRegionSlug,
} from "@matrix-os/contracts";

import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";

import {
  appStorePlanState,
  BILLED_ON_WEB_COPY,
  LINKED_ELSEWHERE_COPY,
  NO_PLAN_FITS_COPY,
  NOT_SOLD_WHERE_COMPUTER_RUNS,
  PENDING_PURCHASE_COPY,
  PURCHASE_IN_PROGRESS_MESSAGE,
  UNCLEAR_PURCHASE_COPY,
  type PaywallScreen,
} from "./paywall";
import { machineSpec, paywallPlans, type PaywallPlan } from "./plans";
import type { AppStoreProducts } from "./products";
import type { AppStorePurchaseOutcome } from "./purchase";
import { isAppStoreRuntime } from "./storekit";

type Entitlement = NonNullable<MatrixBillingStatusV3["entitlement"]>;
type Machine = { vcpus: number; memoryGb: number; diskGb: number };
type RunningComputer = { regionSlug: MatrixHostedBillingRegionSlug; machine: Machine };

/**
 * - `app_store`: the plan is billed by Apple. `live` (7.1), `grace` while a
 *   renewal failed and access goes on (7.3a), `paused` once Apple's grace
 *   period is over and it still retries (no computer until payment is fixed),
 *   `ended` (7.3b).
 * - `free`: the free plan (7.4).
 * - `elsewhere`: read-only. `billedOnWeb` for a plan Stripe bills (6.8);
 *   otherwise granted by Matrix, shown without who bills it.
 */
export type AppStoreBillingView =
  | { kind: "app_store"; state: "live" | "grace" | "paused" | "ended"; entitlement: Entitlement; planLabel: string }
  | { kind: "free" }
  | { kind: "elsewhere"; billedOnWeb: boolean; ended: boolean; planLabel: string };

/** Statuses in which a paid plan still stands, as the platform's `LIVE_PAID_STATUSES`. */
const STANDING_STATUSES = new Set<Entitlement["status"]>(["active", "trialing", "past_due"]);

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

/** The owner's Billing, or null when status does not name a plan (the v1 screen stays). */
export function appStoreBillingView(status: MatrixBillingStatusV3 | null): AppStoreBillingView | null {
  const entitlement = status?.entitlement;
  if (!entitlement) return null;
  if (entitlement.source === "free") return { kind: "free" };
  const planLabel = planLabelOf(entitlement.planSlug);
  if (entitlement.source !== "app_store") {
    return { kind: "elsewhere", billedOnWeb: entitlement.source === "stripe", ended: !STANDING_STATUSES.has(entitlement.status), planLabel };
  }
  const state = appStorePlanState(status);
  if (state === "none") return { kind: "app_store", state: "ended", entitlement, planLabel };
  if (state === "payment-paused") return { kind: "app_store", state: "paused", entitlement, planLabel };
  return { kind: "app_store", state: entitlement.status === "past_due" ? "grace" : "live", entitlement, planLabel };
}

/** The catalog's name for a plan; a neutral one for any other slug (such as `internal`). */
export function planLabelOf(planSlug: string): string {
  return MATRIX_HOSTED_BILLING_PLANS.find((plan) => plan.slug === planSlug)?.label ?? "Your plan";
}

/** The computer as it runs now, which a plan change does not resize; null before it is built. */
export function runningMachineLine(entitlement: Entitlement): string | null {
  const machine = entitlement.appStore?.machine;
  return machine ? machineSpec(machine) : null;
}

/**
 * What the owner reads once their App Store plan ended, in Billing (7.3b) and
 * on the journey gate; null for any other plan. Apple leaves renewal on for a
 * subscription that stopped because a payment failed.
 */
export function endedPlanCopy(
  view: AppStoreBillingView | null,
  { canSubscribe }: { canSubscribe: boolean },
): { title: string; body: string } | null {
  if (view?.kind !== "app_store" || view.state !== "ended") return null;
  const why = view.entitlement.appStore?.autoRenew
    ? "Apple couldn’t take the payment, so the subscription stopped."
    : "The subscription ended.";
  const paused = canSubscribe ? "Your computer is paused until you subscribe again." : "Your computer is paused.";
  return {
    title: `Your ${view.planLabel} plan has ended`,
    body: hasComputer(view.entitlement) ? `${why} ${paused}` : why,
  };
}

/** "15 January 2027", in the phone's time zone; null for a missing or unreadable date. */
export function billingDate(iso: string | null | undefined): string | null {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/** The plan at Apple's price and its machine where the computer runs, when both are known. */
export function currentPlanOf(entitlement: Entitlement, products: AppStoreProducts | null): PaywallPlan | null {
  return products ? paywallPlans(products).find((plan) => plan.planSlug === entitlement.planSlug) ?? null : null;
}

/** A plan of 7.2: StoreKit's price, its machine in the computer's region, and how it differs from the current one. */
export interface ChangePlanChoice {
  plan: PaywallPlan;
  machine: string;
  current: boolean;
  /** The next renewal already moves to this plan, so it can't be bought again. */
  scheduled: boolean;
  /** Apple applies a larger plan now and a smaller one at the next renewal. */
  direction: "upgrade" | "downgrade" | "current";
}

/**
 * The plans the computer can move to, in the catalog's order, with the
 * current one and the one already scheduled. Empty when the region or the
 * computer is unknown, or no other plan is left to choose.
 */
export function changePlanChoices(entitlement: Entitlement, products: AppStoreProducts | null): ChangePlanChoice[] {
  const computer = runningComputer(entitlement);
  if (!computer || !products) return [];
  const currentLevel = groupLevelOf(entitlement.planSlug);
  const scheduledSlug = scheduledPlanOf(entitlement);
  const choices = plansThatFit(computer, products, entitlement.planSlug).map((plan): ChangePlanChoice => {
    const level = groupLevelOf(plan.planSlug);
    const direction = level === currentLevel ? "current" : level < currentLevel ? "upgrade" : "downgrade";
    return {
      plan,
      machine: machineSpec(plan.machines[0]!),
      current: direction === "current",
      scheduled: plan.planSlug === scheduledSlug,
      direction,
    };
  });
  return choices.some(canChoose) ? choices : [];
}

/** The plan the next renewal moves to; null when the plan stays, or renewal is off. */
export function scheduledPlanOf(entitlement: Entitlement): string | null {
  const appStore = entitlement.appStore;
  return appStore?.autoRenew ? appStore.renewalPlanSlug : null;
}

/** A plan the owner neither has nor already moves to. */
export function canChoose(choice: ChangePlanChoice): boolean {
  return !choice.current && !choice.scheduled;
}

/**
 * What 6.1 sells to an owner whose App Store plan ended while their computer
 * still exists: only the plans that computer can deliver, the ended one
 * included only if it fits. `plans` is empty when none does, or when the
 * region or the size is unknown. Null for everyone else (no ended App Store
 * plan, or the computer was deleted), who picks a new computer.
 */
export function pausedComputerOffer(
  status: MatrixBillingStatusV3,
  products: AppStoreProducts,
): { machine: string | null; plans: PaywallPlan[] } | null {
  const view = appStoreBillingView(status);
  if (view?.kind !== "app_store" || view.state !== "ended" || !hasComputer(view.entitlement)) return null;
  const computer = runningComputer(view.entitlement);
  return { machine: runningMachineLine(view.entitlement), plans: computer ? plansThatFit(computer, products) : [] };
}

/** Status names the computer's region, its size, or both while it exists; neither once it was deleted. */
function hasComputer(entitlement: Entitlement): boolean {
  return Boolean(entitlement.runtimePlacement || entitlement.appStore?.machine);
}

function runningComputer(entitlement: Entitlement): RunningComputer | null {
  const regionSlug = entitlement.runtimePlacement?.regionSlug;
  const machine = entitlement.appStore?.machine;
  return regionSlug && machine ? { regionSlug, machine } : null;
}

/**
 * The plans sold in the region the computer runs in whose computer is no
 * bigger than it, each with its machine there only. No plan resizes a
 * computer, so a bigger plan would be charged and never delivered. `keep` is
 * the plan the owner has, listed whatever its size.
 */
function plansThatFit({ regionSlug, machine: computer }: RunningComputer, products: AppStoreProducts, keep?: string): PaywallPlan[] {
  return paywallPlans(products).flatMap((plan) => {
    const machine = plan.machines.find((candidate) => candidate.regionSlug === regionSlug);
    return machine && (plan.planSlug === keep || fitsIn(machine, computer)) ? [{ ...plan, machines: [machine] }] : [];
  });
}

function fitsIn(machine: Machine, computer: Machine): boolean {
  return machine.vcpus <= computer.vcpus && machine.memoryGb <= computer.memoryGb && machine.diskGb <= computer.diskGb;
}

/** The choice 7.2 opens on: the next larger plan, else the next smaller one that is not already scheduled. */
export function firstChangeChoice(choices: ChangePlanChoice[]): ChangePlanChoice | null {
  const currentIndex = choices.findIndex((choice) => choice.current);
  const isUpgrade = (choice: ChangePlanChoice) => choice.direction === "upgrade" && canChoose(choice);
  return choices.slice(currentIndex + 1).find(isUpgrade)
    ?? choices.find(isUpgrade)
    ?? choices.find(canChoose)
    ?? null;
}

/** "Move to Builder or Max" */
export function changePlanDetail(choices: ChangePlanChoice[]): string {
  const others = choices.filter(canChoose).map((choice) => choice.plan.label);
  if (others.length <= 1) return `Move to ${others[0] ?? "another plan"}`;
  return `Move to ${others.slice(0, -1).join(", ")} or ${others.at(-1)}`;
}

/** Apple's level within the subscription group: 1 is the largest plan. */
function groupLevelOf(planSlug: string): number {
  return MATRIX_APP_STORE_PLAN_PRODUCTS.find((product) => product.planSlug === planSlug)?.groupLevel ?? Number.MAX_SAFE_INTEGER;
}

/**
 * Who bills the owner, as Delete account knows it (7.7, iOS):
 * - `apple`: an App Store plan; `endsOn` once its renewal is off.
 * - `unknown`: billing status v3 could not be read.
 */
export type AppleBilling =
  | { kind: "apple"; planLabel: string; endsOn: string | null }
  | { kind: "unknown" };

/**
 * Where the owner cancels an App Store subscription: Apple's sheet on iOS. On
 * Android the plan was bought on an iPhone or iPad, and only Apple's Settings
 * there can cancel it.
 */
export function appleCancelPlace(): string {
  return isAppStoreRuntime() ? "in the App Store" : "in Settings on your iPhone or iPad";
}

/** The Delete account confirmation's sentence about billing; null when Apple bills nothing. */
export function deletionBillingSentence(billing: AppleBilling | null): string {
  if (!billing) return "Billing stops now and does not restart if you cancel.";
  if (billing.kind === "unknown") {
    return `If you subscribed through the App Store, Apple keeps billing until you cancel it ${isAppStoreRuntime() ? "there" : appleCancelPlace()}.`;
  }
  if (billing.endsOn) return `Your ${billing.planLabel} plan ends on ${billing.endsOn}, and Apple won’t charge you again.`;
  return `Apple keeps billing your subscription until you cancel it ${appleCancelPlace()}.`;
}

/** "$10 of Matrix AI credit" */
export function creditPackLabel(pack: MatrixAppStoreCreditPack): string {
  const amount = MATRIX_APP_STORE_CREDIT_PRODUCTS.find((product) => product.pack === pack)?.amountUsd;
  return amount === undefined ? "Matrix AI credit" : `$${amount} of Matrix AI credit`;
}

/**
 * What Billing says after a purchase from 7.2 or 7.5:
 * - `stay`: Apple's sheet was cancelled; nothing to say.
 * - `keep-open`: nothing was charged; the sheet stays open.
 * - `close`: the sheet closes and Billing reads status again (a charge, or
 *   one StoreKit can't rule out).
 * - `support`: Apple charged and the server refused; the alert offers Contact support.
 */
export type BillingPurchaseResult =
  | { kind: "stay" }
  | { kind: "keep-open" | "close" | "support"; title: string; message: string };

const NOT_CHARGED = { title: "Purchase didn’t go through", message: "You haven’t been charged. Try again." } as const;

/** 7.2 changes the owner's plan; 7.5 buys credit. A credit purchase that completed shows 7.6 instead. */
export function billingPurchaseResult(
  outcome: AppStorePurchaseOutcome,
  purchase: { kind: "plan"; label: string; renewal: string | null } | { kind: "credit" },
): BillingPurchaseResult {
  switch (outcome.kind) {
    case "cancelled":
      return { kind: "stay" };
    case "completed":
      return purchase.kind === "plan"
        ? { kind: "close", title: "Plan changed", message: `You’re on ${purchase.label} now.` }
        : { kind: "close", title: "Credit added", message: "Your credit is ready to use." };
    case "scheduled":
      if (purchase.kind === "plan") {
        return {
          kind: "close",
          title: "Plan change scheduled",
          message: purchase.renewal ? `You move to ${purchase.label} on ${purchase.renewal}.` : `You move to ${purchase.label} at your next renewal.`,
        };
      }
      return { kind: "close", ...purchaseAlert({ kind: "confirming" }) };
    case "awaiting_approval":
      return { kind: "close", ...purchaseAlert({ kind: "waiting" }) };
    case "confirming":
      return { kind: "close", ...purchaseAlert({ kind: "confirming" }) };
    case "needs_restore":
      return { kind: "close", ...purchaseAlert({ kind: "needs-restore" }) };
    case "failed":
      return { kind: "keep-open", ...NOT_CHARGED };
    // Apple may have charged: the sheet closes and Billing reads status again.
    case "unclear":
      return { kind: "close", title: UNCLEAR_PURCHASE_COPY.title, message: UNCLEAR_PURCHASE_COPY[purchase.kind] };
    case "unavailable":
      return { kind: "keep-open", ...purchaseAlert({ kind: "purchases-off" }) };
    case "refused":
      if (outcome.code === "linked_to_another_account") return { kind: "keep-open", ...purchaseAlert({ kind: "linked-elsewhere" }) };
      // Apple has the money: "you haven't been charged" would be untrue.
      if (outcome.charged) return { kind: "support", ...purchaseAlert({ kind: "needs-support" }) };
      return { kind: "keep-open", ...billingRefusal(outcome.code) };
  }
}

/** A refusal before Apple was asked: nothing was charged. */
function billingRefusal(code: string): { title: string; message: string } {
  switch (code) {
    case "billed_elsewhere":
      return { title: BILLED_ON_WEB_COPY.title, message: BILLED_ON_WEB_COPY.body };
    // Another Apple Account pays for the plan, or the plan changed since Billing opened.
    case "billed_by_app_store":
      return {
        title: "Plan not changed",
        message: "Your plan is billed to a different Apple Account, or it changed since this page opened. Check Manage subscription, then try again.",
      };
    case "capacity_unavailable":
      return { title: "Plan not changed", message: NOT_SOLD_WHERE_COMPUTER_RUNS };
    case "rate_limited":
      return { title: NOT_CHARGED.title, message: "You’ve tried a few times. Wait a few minutes, then try again." };
    // The rollout flag turned off, or no answer: either way nothing was bought.
    case "unavailable":
      return { title: NOT_CHARGED.title, message: "The App Store purchase couldn’t start. You haven’t been charged. Try again later." };
    case "free_upgrade_unavailable":
      return { title: NOT_CHARGED.title, message: FREE_PLAN_COPY.morePlans };
    case "purchase_in_progress":
      return { title: NOT_CHARGED.title, message: PURCHASE_IN_PROGRESS_MESSAGE };
    default:
      return NOT_CHARGED;
  }
}

/** An alert for an outcome over Billing, where 6.1's full screens do not apply. */
export function purchaseAlert(screen: PaywallScreen): { title: string; message: string } {
  switch (screen.kind) {
    case "waiting":
      return { title: PENDING_PURCHASE_COPY.title, message: `${PENDING_PURCHASE_COPY.body} It shows here then.` };
    case "confirming":
      return { title: "Confirming your purchase", message: "Your payment went through. It shows here in a few minutes." };
    case "failed":
      return { title: "Purchase didn’t go through", message: screen.message ?? "You haven’t been charged. Try again." };
    case "unclear":
      return { title: UNCLEAR_PURCHASE_COPY.title, message: UNCLEAR_PURCHASE_COPY.plan };
    case "linked-elsewhere":
      return { title: LINKED_ELSEWHERE_COPY.title, message: LINKED_ELSEWHERE_COPY.body };
    case "plans-unavailable":
      return { title: "Plans didn’t load", message: "We couldn’t reach the App Store. Check your connection and try again." };
    case "purchases-off":
      return { title: "Purchases are turned off", message: "In-app purchases aren’t available for this account right now." };
    case "billed-elsewhere":
      return { title: BILLED_ON_WEB_COPY.title, message: BILLED_ON_WEB_COPY.body };
    case "needs-support":
      return {
        title: "We couldn’t finish your purchase",
        message: "Apple took the payment, but we couldn’t apply it to this account. Contact support and we’ll sort it out.",
      };
    case "needs-restore":
      return {
        title: "Restore your purchase",
        message: "Apple has a purchase this account hasn’t claimed yet. Tap Restore purchases to use it here.",
      };
    case "no-plan-fits":
      return { title: NO_PLAN_FITS_COPY.title, message: NO_PLAN_FITS_COPY.body };
  }
}
