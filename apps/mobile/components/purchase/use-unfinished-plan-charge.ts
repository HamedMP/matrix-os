import { useEffect, useRef, useState } from "react";
import { getPendingTransactionsIOS } from "expo-iap";

import { confirmAppStoreTransaction, type AppStoreConfirmation } from "@/lib/app-store/confirm";
import { hasLiveAppStorePlan, type PaywallScreen } from "@/lib/app-store/paywall";
import { connectToAppStore, defaultSleep, isApplePurchase, logAppStore, matrixProductOf, type AppStoreSession } from "@/lib/app-store/storekit";
import { fetchAppStoreBillingStatus } from "@/lib/requests/app-store";

/** Refusals that say the charge is not this account's to wait on: another account's, or not Matrix's. */
const NOT_THIS_ACCOUNT: ReadonlySet<string> = new Set(["linked_to_another_account", "invalid_purchase"]);

/**
 * How long the launch check waits for StoreKit before going on as if nothing
 * were unfinished. The transaction listener still confirms what it finds later.
 */
export const UNFINISHED_CHECK_TIMEOUT_MS = 10_000;

export type UnfinishedPlanCharge =
  | { kind: "none" }
  /** The server holds the plan and billing status shows it live: its computer can be built. */
  | { kind: "confirmed" }
  /** Apple charged for this account and the server has not applied it: 6.4, or support. */
  | { kind: "show"; screen: PaywallScreen };

/**
 * Whether StoreKit holds a plan purchase Apple charged for this account that
 * the server has not confirmed: the app closed during 6.4, or the server was
 * down. Asked once a session while `enabled`, before any screen that could
 * start a free computer, so a paid charge never ends in the free set-up. The
 * server's answer for this account decides whose the charge is. Returns
 * whether the check is still running; once it has answered (through `found`),
 * the gate shows the journey's own screens again.
 */
export function useUnfinishedPlanCharge(
  session: AppStoreSession,
  enabled: boolean,
  on: { found: (charge: Exclude<UnfinishedPlanCharge, { kind: "none" }>) => void },
): { checking: boolean } {
  const [checked, setChecked] = useState(false);
  const latest = useRef(on);
  useEffect(() => { latest.current = on; }, [on]);

  useEffect(() => {
    if (!enabled || checked) return;
    let active = true;
    void findUnfinishedPlanCharge(session).then((found) => {
      if (!active) return;
      setChecked(true);
      if (found.kind !== "none") latest.current.found(found);
    });
    return () => { active = false; };
  }, [enabled, checked, session]);

  return { checking: enabled && !checked };
}

async function findUnfinishedPlanCharge(session: AppStoreSession): Promise<UnfinishedPlanCharge> {
  const plans = await unfinishedPlanPurchases(session);
  if (plans.length === 0) return { kind: "none" };
  // Shares the launch listener's request for the same transaction, if one is running.
  const answers = await Promise.all(plans.map((purchase) => confirmAppStoreTransaction(purchase, session, { retry: false })));
  const charge = chargeOf(answers);
  // `already_processed` also answers an old transaction whose plan was refunded
  // or has ended: only a plan billing status shows live is built.
  if (charge.kind === "confirmed" && !await hasLivePlan(session)) return { kind: "none" };
  return charge;
}

/** The plan purchases StoreKit holds unfinished; none when StoreKit fails or does not answer in time. */
async function unfinishedPlanPurchases(session: AppStoreSession): Promise<Awaited<ReturnType<typeof getPendingTransactionsIOS>>> {
  const stop = new AbortController();
  const asked = (async () => {
    await connectToAppStore();
    return getPendingTransactionsIOS();
  })().then((purchases) => ({ purchases }), (error: unknown) => ({ error }));
  const timedOut = (session.sleep ?? defaultSleep)(UNFINISHED_CHECK_TIMEOUT_MS, stop.signal).then(() => ({ timedOut: true as const }));
  const answer = await Promise.race([asked, timedOut]);
  stop.abort();
  // The launch listener and the next launch try again.
  if ("timedOut" in answer) {
    logAppStore("unfinished_plan_check_timed_out");
    return [];
  }
  if ("error" in answer) {
    logAppStore("unfinished_plan_check_failed", answer.error);
    return [];
  }
  return answer.purchases.filter((purchase) =>
    isApplePurchase(purchase) && purchase.purchaseState === "purchased" && matrixProductOf(purchase)?.kind === "plan");
}

/** Whether billing status shows a live App Store plan for this account. A failed read is a no. */
async function hasLivePlan(session: AppStoreSession): Promise<boolean> {
  try {
    return hasLiveAppStorePlan(await fetchAppStoreBillingStatus(session.getToken));
  } catch (error: unknown) {
    logAppStore("unfinished_plan_status_failed", error);
    return false;
  }
}

/**
 * One answer for every unfinished plan transaction, the one that needs most
 * first: a charge only support can settle (refused for this account, or held
 * as `pending`), then one the server has not confirmed (6.4), and a confirmed
 * one last, so an old confirmed transaction never hides a charge still waiting.
 */
function chargeOf(answers: AppStoreConfirmation[]): UnfinishedPlanCharge {
  const needsSupport = answers.some((answer) =>
    (answer.kind === "refused" && !NOT_THIS_ACCOUNT.has(answer.code))
    || (answer.kind === "unconfirmed" && answer.reason === "pending"));
  if (needsSupport) return { kind: "show", screen: { kind: "needs-support" } };
  // `unclaimed` has no account yet: it waits for Restore, not for this account's server.
  if (answers.some((answer) => answer.kind === "unconfirmed" && answer.reason === "unavailable")) {
    return { kind: "show", screen: { kind: "confirming" } };
  }
  if (answers.some((answer) => answer.kind === "confirmed")) return { kind: "confirmed" };
  return { kind: "none" };
}
