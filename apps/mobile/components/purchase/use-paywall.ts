import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import type { MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";

import { pausedComputerOffer } from "@/lib/app-store/billing";
import { firstHeldPlanIntent, giveBackUnbought, readKeptPlanIntent, readKeptPlanIntents } from "@/lib/app-store/kept-intent";
import { afterPurchase, afterRestore, hasLiveAppStorePlan, type CheckPlanStep, type PaywallScreen, type PaywallStep, type RestoreStep } from "@/lib/app-store/paywall";
import { deviceTimeZone, paywallPlans, planRegion, type PaywallPlan } from "@/lib/app-store/plans";
import { loadAppStoreProducts } from "@/lib/app-store/products";
import { purchaseFromAppStore } from "@/lib/app-store/purchase";
import { restoreAppStorePurchases } from "@/lib/app-store/restore";
import { defaultSleep, type AppStoreSession } from "@/lib/app-store/storekit";
import { fetchAppStoreBillingStatus } from "@/lib/requests/app-store";
import { askToClaimPurchases } from "./ask-to-claim";
import type { PaywallChoice } from "./PlansScreen";

/** How often 6.3 and 6.4 ask whether the purchase reached the server (Ask to Buy, a late notification). */
export const PLAN_CHECK_INTERVAL_MS = 5_000;
/** How many times they ask (a minute) before they offer support; the next launch tries again. */
export const PLAN_CHECK_LIMIT = 12;
const PREFERRED_PLAN = "matrix_starter";

export type PaywallView =
  | { step: "closed" }
  | { step: "loading" }
  | { step: "plans" }
  | { step: "screen"; screen: PaywallScreen };

/**
 * The paywall's state (Figma section 6): loading the offer, the choice on
 * 6.1, the purchase or Restore that is running, and the screen that follows.
 * `onPlanActive` runs once billing status shows a live App Store plan, to
 * build its computer, and at most once each time the paywall opens;
 * `onStartFree` when the owner picks the free plan instead.
 *
 * Invariant: nothing here starts a free computer while a plan purchase is
 * running, waits on Apple, or Apple has charged one the server has not
 * confirmed. 6.1's controls are off while a purchase runs; 6.3 and 6.4 lead
 * only to the plan, support or (6.3, nothing charged) back to 6.1, where the
 * free plan stays off while this device holds the purchase's intent
 * (`purchaseOutstanding`). The server refuses Free then too.
 */
export function usePaywall({ session, onPlanActive, onStartFree }: {
  session: AppStoreSession;
  onPlanActive: () => void;
  onStartFree: () => void;
}) {
  const [view, setView] = useState<PaywallView>({ step: "closed" });
  const [plans, setPlans] = useState<PaywallPlan[]>([]);
  // The owner's paused computer, which `plans` then fit; null when a plan gets a new one.
  const [pausedMachine, setPausedMachine] = useState<string | null>(null);
  const [choice, setChoice] = useState<PaywallChoice>(PREFERRED_PLAN);
  const [regionSlug, setRegionSlug] = useState<MatrixHostedBillingRegionSlug | null>(null);
  const [busy, setBusy] = useState<"purchase" | "restore" | null>(null);
  const [checking, setChecking] = useState(false);
  // This device holds a plan purchase's intent: the purchase may still go through.
  const [outstanding, setOutstanding] = useState(false);
  // The build started from this paywall: 6.3's Check again and its own checks may both see the plan.
  const started = useRef(false);
  const [timeZone] = useState(deviceTimeZone);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // The latest callbacks, for the waits below that outlive a render.
  const latest = useRef({ onPlanActive, onStartFree });
  useEffect(() => { latest.current = { onPlanActive, onStartFree }; }, [onPlanActive, onStartFree]);

  // Stable: it reads refs and a state setter only, so the waits below can hold it.
  const finish = useRef(() => {
    if (started.current) return;
    started.current = true;
    setView({ step: "closed" });
    latest.current.onPlanActive();
  }).current;

  function apply(step: Exclude<PaywallStep | RestoreStep, CheckPlanStep | { kind: "check-offer" }>) {
    if (!mounted.current) return;
    if (step.kind === "show") return setView({ step: "screen", screen: step.screen });
    setView({ step: "plans" });
    if (step.kind === "alert") Alert.alert(step.title, step.message);
  }

  /** Builds only once status shows the plan live; otherwise the step's own screen or alert. */
  async function settle(step: PaywallStep | RestoreStep) {
    if (step.kind === "check-offer") {
      const offer = await stillSells(session);
      if (!mounted.current) return;
      return apply({ kind: "show", screen: offer ? { kind: "failed" } : { kind: "purchases-off" } });
    }
    if (step.kind !== "check-plan") return apply(step);
    const live = await hasAppStorePlan(session);
    if (!mounted.current) return;
    if (live) return finish();
    apply(step.otherwise);
  }

  /** Opens 6.1; `freeAvailable` when the free plan is one of its choices (opened from 3.1). */
  async function open({ freeAvailable }: { freeAvailable: boolean }) {
    started.current = false;
    setView({ step: "loading" });
    const [loaded, kept] = await Promise.all([loadPlans(session), readKeptPlanIntents(session)]);
    if (!mounted.current) return;
    const held = firstHeldPlanIntent(kept);
    setOutstanding(held !== null);
    // A purchase StoreKit never charged is given back again, without holding up the plans.
    if (kept.some((intent) => intent.state === "not_bought" || intent.state === "unseen")) void giveBack();
    if (loaded.kind === "screen") return setView({ step: "screen", screen: loaded.screen });
    setPlans(loaded.plans);
    setPausedMachine(loaded.pausedMachine);
    setChoice((current) => (current === "free" && freeAvailable && !held) || loaded.plans.some((plan) => plan.planSlug === current)
      ? current
      : (loaded.plans.find((plan) => plan.planSlug === PREFERRED_PLAN) ?? loaded.plans[0]!).planSlug);
    setView({ step: "plans" });
  }

  async function giveBack() {
    const holder = await giveBackUnbought(session);
    if (mounted.current) setOutstanding(holder !== null);
  }

  /** Buys the plan chosen on 6.1, in its region. */
  async function buy() {
    const plan = plans.find((candidate) => candidate.planSlug === choice);
    if (busy || !plan) return;
    setBusy("purchase");
    setView({ step: "plans" });
    const outcome = await purchaseFromAppStore({ kind: "plan", planSlug: plan.planSlug, regionSlug: planRegion(plan, regionSlug, timeZone) }, session);
    if (!mounted.current) return;
    // 6.1 stays busy until status says what happened, so nothing can leave it meanwhile.
    await settle(afterPurchase(outcome, { existingComputer: pausedMachine !== null }));
    const held = await readKeptPlanIntent(session);
    if (!mounted.current) return;
    setOutstanding(held !== null);
    setBusy(null);
  }

  /** Restore purchases; it asks, naming this account, before it links a purchase that has none. */
  async function restore() {
    if (busy) return;
    setBusy("restore");
    const outcome = await restoreAppStorePurchases(session, { confirmClaim: askToClaimPurchases });
    if (!mounted.current) return;
    const step = afterRestore(outcome);
    // A no to linking changes nothing: the screen stays as it was.
    if (step.kind !== "stay") await settle(step);
    if (mounted.current) setBusy(null);
  }

  async function checkAgain() {
    if (checking) return;
    setChecking(true);
    const active = await hasAppStorePlan(session);
    if (!mounted.current) return;
    setChecking(false);
    if (active) finish();
  }

  // 6.3 and 6.4 keep asking on their own for a minute: the purchase may reach
  // the server through Apple's notification or the root listener rather than
  // this flow. Then they offer support; the transaction stays unfinished, so
  // the next launch sends it again.
  const asking = view.step === "screen" && (view.screen.kind === "waiting" || view.screen.kind === "confirming") && !view.screen.late
    ? view.screen.kind
    : null;
  useEffect(() => {
    if (!asking) return;
    const stop = new AbortController();
    void waitForLivePlan(session, stop.signal).then((live) => {
      // Unmounting or leaving the screen aborts.
      if (stop.signal.aborted) return;
      if (live) return finish();
      setView({ step: "screen", screen: { kind: asking, late: true } });
    });
    return () => stop.abort();
  }, [asking, session, finish]);

  return {
    view,
    plans,
    pausedMachine,
    choice,
    regionSlug,
    timeZone,
    busy,
    checking,
    /** A plan purchase from this device may still go through: 6.1's free plan is off. */
    purchaseOutstanding: outstanding,
    open,
    close: () => setView({ step: "closed" }),
    /** A screen for a charge found outside a purchase (an unfinished plan transaction at launch): 6.4 or support. */
    showScreen: (screen: PaywallScreen) => {
      started.current = false;
      setView({ step: "screen", screen });
    },
    backToPlans: () => setView(plans.length > 0 ? { step: "plans" } : { step: "closed" }),
    choose: setChoice,
    chooseRegion: setRegionSlug,
    buy,
    restore,
    checkAgain,
    setUpFree: () => {
      if (outstanding) return;
      setView({ step: "closed" });
      latest.current.onStartFree();
    },
  };
}

type LoadedPlans = { kind: "plans"; plans: PaywallPlan[]; pausedMachine: string | null } | { kind: "screen"; screen: PaywallScreen };

/**
 * The offer from status v2, priced by StoreKit: 6.7b when the server sells
 * nothing, 6.7a when nothing loads. An owner whose paused computer still
 * exists gets only the plans it can deliver, in its region.
 */
async function loadPlans(session: AppStoreSession): Promise<LoadedPlans> {
  try {
    const status = await fetchAppStoreBillingStatus(session.getToken);
    if (!status.canPurchaseInApp || !status.appStoreOffer) return { kind: "screen", screen: { kind: "purchases-off" } };
    const products = await loadAppStoreProducts(status.appStoreOffer);
    const plans = paywallPlans(products);
    if (plans.length === 0) return { kind: "screen", screen: { kind: "plans-unavailable" } };
    const paused = pausedComputerOffer(status, products);
    if (!paused) return { kind: "plans", plans, pausedMachine: null };
    if (paused.plans.length === 0) return { kind: "screen", screen: { kind: "no-plan-fits" } };
    return { kind: "plans", plans: paused.plans, pausedMachine: paused.machine };
  } catch (error: unknown) {
    console.warn("[mobile] plans unavailable", error instanceof Error ? error.name : typeof error);
    return { kind: "screen", screen: { kind: "plans-unavailable" } };
  }
}

/** Asks every few seconds, up to `PLAN_CHECK_LIMIT` times, whether the server holds a live App Store plan. */
async function waitForLivePlan(session: AppStoreSession, signal: AbortSignal): Promise<boolean> {
  for (let check = 0; check < PLAN_CHECK_LIMIT; check += 1) {
    await defaultSleep(PLAN_CHECK_INTERVAL_MS, signal);
    if (signal.aborted) return false;
    if (await hasAppStorePlan(session)) return true;
  }
  return false;
}

/** Whether this account may still buy in the app. A failed read is a yes: 6.5 offers to try again. */
async function stillSells(session: AppStoreSession): Promise<boolean> {
  try {
    const status = await fetchAppStoreBillingStatus(session.getToken);
    return status.canPurchaseInApp && status.appStoreOffer !== null;
  } catch (error: unknown) {
    console.warn("[mobile] offer check failed", error instanceof Error ? error.name : typeof error);
    return true;
  }
}

/** Whether the server now holds a live App Store plan for this owner. A failed check is a no. */
async function hasAppStorePlan(session: AppStoreSession): Promise<boolean> {
  try {
    return hasLiveAppStorePlan(await fetchAppStoreBillingStatus(session.getToken));
  } catch (error: unknown) {
    console.warn("[mobile] plan check failed", error instanceof Error ? error.name : typeof error);
    return false;
  }
}
