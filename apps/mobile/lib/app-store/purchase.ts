import {
  getAvailablePurchases,
  purchaseErrorListener,
  purchaseUpdatedListener,
  requestPurchase,
  type Purchase,
} from "expo-iap";
import { randomUUID } from "expo-crypto";
import type { MatrixAppStoreIntentRequest } from "@matrix-os/contracts";

import { createAppStoreIntent, type AppStoreFailureCode } from "@/lib/requests/app-store";
import { confirmAppStoreTransaction, expectAppStorePurchase, type AppStoreConfirmation } from "./confirm";
import {
  dropKeptPlanIntent,
  endPlanIntentStart,
  expectKeptPlanIntent,
  forgetKeptPlanIntent,
  giveBackUnbought,
  keepPlanIntent,
  keepStartingPlanIntent,
  markKeptPlanIntent,
  readKeptPlanIntents,
  releaseKeptPlanIntent,
} from "./kept-intent";
import { connectToAppStore, defaultSleep, isApplePurchase, isAppStoreRuntime, logAppStore, matrixProductOf, sameAppAccountToken, type AppStoreSession } from "./storekit";

/** What the owner asks to buy; a plan change's current subscription is read from StoreKit here. */
export type AppStorePurchaseRequest =
  | Omit<Extract<MatrixAppStoreIntentRequest, { kind: "plan" }>, "originalTransactionId">
  | Extract<MatrixAppStoreIntentRequest, { kind: "credit" }>;

/**
 * How a purchase ended, for the paywall (Figma 6.2–6.7):
 * - `completed`: the server applied it and StoreKit finished it.
 * - `awaiting_approval`: Ask to Buy or a bank check (6.3); the launch listener
 *   confirms it when Apple approves.
 * - `confirming`: Apple charged, the server has not confirmed yet (6.4); the
 *   transaction stays unfinished and is sent again at the next launch.
 * - `scheduled`: a plan change Apple applies at the next renewal (a
 *   downgrade); nothing is charged now.
 * - `needs_restore`: Apple's transaction has no owner yet; Restore claims it.
 * - `refused`: the server refused (6.5, or the code's own screen). `charged`
 *   says Apple took the payment first (the server refused the transaction,
 *   not the intent), so the screen must not say nothing was charged.
 * - `cancelled`, `failed`: it ended with nothing charged: the owner cancelled,
 *   it stopped before Apple's sheet, or StoreKit's error proves it.
 * - `unclear`: StoreKit's error can't tell whether Apple charged (a network or
 *   unnamed error). A plan's intent stays held, and a charge that arrives late
 *   is applied without the owner (the root listener, the next launch, or
 *   Apple's notification), so the screen must not say nothing was charged.
 * - `unavailable`: not an App Store build.
 */
export type AppStorePurchaseOutcome =
  | { kind: "completed"; status: "active" | "credited" | "already_processed" }
  | { kind: "awaiting_approval" }
  | { kind: "confirming" }
  | { kind: "scheduled" }
  | { kind: "needs_restore" }
  | { kind: "refused"; code: AppStoreFailureCode; charged: boolean }
  | { kind: "cancelled" }
  | { kind: "failed" }
  | { kind: "unclear" }
  | { kind: "unavailable" };

const CANCELLED_CODES = new Set(["user-cancelled"]);
/**
 * How long to wait for StoreKit's event after the purchase sheet returned no
 * purchase of this intent. A pending purchase can end that way; the launch
 * listener confirms it if Apple approves it later.
 */
export const PURCHASE_RESULT_WAIT_MS = 10_000;
const AWAITING_APPROVAL_CODES = new Set(["deferred-payment", "pending"]);
/**
 * StoreKit errors raised before Apple charges anything: the plan intent can be
 * given back. A network or unnamed error can't tell, so it keeps the intent.
 */
const NOTHING_BOUGHT_CODES: ReadonlySet<string> = new Set([
  "user-cancelled",
  "item-unavailable",
  "sku-not-found",
  "query-product",
  "empty-sku-list",
  "sku-offer-mismatch",
  "already-owned",
  "iap-not-available",
  "billing-unavailable",
  "feature-not-supported",
  "not-prepared",
  "init-connection",
  "developer-error",
]);
/** StoreKit refused a second purchase while one is on screen: that one goes on. */
const IN_PROGRESS_CODE = "purchase-in-progress";

/** The purchase on screen; StoreKit runs one at a time. */
let running: { key: string; outcome: Promise<AppStorePurchaseOutcome> } | null = null;

/**
 * Buys a plan or a credit pack: the server's checks first (the intent), then
 * Apple's purchase sheet with the owner's appAccountToken, then the server's
 * confirmation before StoreKit finishes the transaction. A second call for the
 * purchase on screen (a second tap) gets its outcome; a call for another one
 * fails at once. Neither asks the server or Apple for anything.
 */
export function purchaseFromAppStore(request: AppStorePurchaseRequest, session: AppStoreSession): Promise<AppStorePurchaseOutcome> {
  if (!isAppStoreRuntime()) return Promise.resolve({ kind: "unavailable" });
  const key = requestKey(request);
  // Another purchase while one is on screen would be told that one's outcome; nothing is bought for it.
  if (running) return running.key === key ? running.outcome : Promise.resolve({ kind: "failed" });
  const outcome = purchase(request, session).finally(() => { running = null; });
  running = { key, outcome };
  return outcome;
}

function requestKey(request: AppStorePurchaseRequest): string {
  return request.kind === "plan" ? `plan:${request.planSlug}:${request.regionSlug}` : `credit:${request.pack}`;
}

async function purchase(request: AppStorePurchaseRequest, session: AppStoreSession): Promise<AppStorePurchaseOutcome> {
  try {
    if (!await connectToAppStore()) {
      // An intent now would only spend the hourly limit.
      logAppStore("not_connected");
      return { kind: "failed" };
    }
  } catch (error: unknown) {
    logAppStore("connect_failed", error);
    return { kind: "failed" };
  }

  let intentRequest: MatrixAppStoreIntentRequest = request;
  let gaveBack: string[] = [];
  if (request.kind === "plan") {
    // The newest intent the platform may hold for this device is replaced, not
    // refused as another device's; those StoreKit never charged are given back.
    const kept = await readKeptPlanIntents(session);
    const holding = kept.find((intent) => intent.state === "open" || intent.state === "held");
    gaveBack = kept.filter((intent) => intent.state === "not_bought" || intent.state === "unseen").map((intent) => intent.intentId);
    const originalTransactionId = await currentPlanTransaction();
    const intentId = randomUUID();
    intentRequest = {
      ...request,
      intentId,
      ...(originalTransactionId ? { originalTransactionId } : {}),
      ...(holding ? { replacesIntentId: holding.intentId } : {}),
      ...(gaveBack.length > 0 ? { notBoughtIntentIds: gaveBack } : {}),
    };
    if (!await keepStartingPlanIntent(session, intentId)) return { kind: "failed" };
  }
  const answer = await createAppStoreIntent(session.getToken, intentRequest);
  if (!answer.ok) {
    if (intentRequest.kind === "plan" && intentRequest.intentId) await unstarted(session, intentRequest.intentId, answer.unanswered === true);
    return { kind: "refused", code: answer.code, charged: false };
  }
  const intent = answer.value;
  const plan = request.kind === "plan";
  if (plan) {
    const kept = await keepPlanIntent(session, intent, gaveBack);
    endPlanIntentStart(intent.intentId);
    if (!kept) {
      // Without a record of the sheet, the next launch could not tell what it holds.
      await releaseKeptPlanIntent(session, intent.intentId);
      return { kind: "failed" };
    }
  }
  const forget = expectAppStorePurchase(intent.productId, {
    ...intent,
    onConfirmed: plan ? () => forgetKeptPlanIntent(session, intent.intentId) : undefined,
  });
  const { outcome, nothingBought } = await purchaseWithStoreKit(intent, request.kind, session);
  const held = plan
    ? await settlePlanIntent(session, intent.intentId, outcome, nothingBought)
    : outcome.kind === "awaiting_approval" || outcome.kind === "confirming";
  // A purchase still on its way keeps its intent, so its transaction is sent with it whenever it arrives.
  if (!held) forget();
  return outcome;
}

/**
 * A plan start that got no intent. When the platform refused, it made none, so
 * the device forgets it. When no answer came the platform may hold it, though
 * StoreKit never saw it: it is given back now, and without an answer the next
 * purchase, 6.1 and the next launch give it back. If the platform does not
 * hold it yet, the start may still arrive, so it is kept as `unseen`.
 */
async function unstarted(session: AppStoreSession, intentId: string, unanswered: boolean): Promise<void> {
  endPlanIntentStart(intentId);
  if (!unanswered) {
    await dropKeptPlanIntent(session, intentId);
    return;
  }
  await giveBackUnbought(session);
}

/**
 * What the plan intent becomes once StoreKit has answered, as the server sees
 * it too. Returns whether its purchase may still arrive.
 * - StoreKit proved nothing was bought (a cancel, a downgrade Apple applies at
 *   renewal, an error raised before any charge): given back. The intent it
 *   replaced, if the server holds that one again, is expected in its place.
 * - Applied: forgotten, with those it replaced.
 * - Charged and refused: the server closed it, and holds the one it replaced again.
 * - Anything else (pending approval, no answer, an error that can't tell, a
 *   charge not yet applied): held. The server holds it for a day, and Apple
 *   may still deliver its purchase, so the next launch never gives it back.
 */
async function settlePlanIntent(
  session: AppStoreSession,
  intentId: string,
  outcome: AppStorePurchaseOutcome,
  nothingBought: boolean,
): Promise<boolean> {
  if (nothingBought) {
    const { holder } = await releaseKeptPlanIntent(session, intentId);
    if (holder && holder.intentId !== intentId) expectKeptPlanIntent(session, holder);
    return false;
  }
  if (outcome.kind === "completed") {
    await forgetKeptPlanIntent(session, intentId);
    return false;
  }
  if (outcome.kind === "refused" && outcome.charged) {
    const holder = await dropKeptPlanIntent(session, intentId);
    if (holder) expectKeptPlanIntent(session, holder);
    return false;
  }
  await markKeptPlanIntent(session, intentId, "held");
  return true;
}

/** How StoreKit ended a purchase, and what that proves about the intent. */
interface StoreKitResult {
  outcome: AppStorePurchaseOutcome;
  /** StoreKit proved nothing was bought. */
  nothingBought: boolean;
}

function purchaseWithStoreKit(
  intent: { productId: string; appAccountToken: string },
  kind: AppStorePurchaseRequest["kind"],
  session: AppStoreSession,
): Promise<StoreKitResult> {
  return new Promise((resolve) => {
    let settled = false;
    let nothingBought = false;
    // This intent's purchase arrived: the flow ends with its confirmation, never with the wait.
    let arrived = false;
    const wait = new AbortController();
    const subscriptions: Array<{ remove(): void }> = [];
    const finish = (outcome: AppStorePurchaseOutcome) => {
      if (settled) return;
      settled = true;
      wait.abort();
      for (const subscription of subscriptions) subscription.remove();
      resolve({ outcome, nothingBought: nothingBought || outcome.kind === "cancelled" || outcome.kind === "scheduled" });
    };
    const pending = () => finish({ kind: "awaiting_approval" });
    const purchased = (purchase: Purchase) => {
      if (settled || arrived || !isApplePurchase(purchase) || purchase.productId !== intent.productId) return;
      if (!sameAppAccountToken(intent.appAccountToken, purchase.appAccountToken)) return;
      if (purchase.purchaseState === "pending") return pending();
      if (purchase.purchaseState !== "purchased") return;
      arrived = true;
      void confirmAppStoreTransaction(purchase, session).then((confirmation) => finish(outcomeOf(confirmation)));
    };
    const failed = (code: string | undefined) => {
      if (code && CANCELLED_CODES.has(code)) return finish({ kind: "cancelled" });
      if (code && AWAITING_APPROVAL_CODES.has(code)) return pending();
      logAppStore(`purchase_failed:${code ?? "unknown"}`);
      nothingBought = code !== undefined && NOTHING_BOUGHT_CODES.has(code);
      return finish(nothingBought ? { kind: "failed" } : { kind: "unclear" });
    };

    subscriptions.push(purchaseUpdatedListener(purchased));
    subscriptions.push(purchaseErrorListener((error) => {
      // Only this purchase's own errors end it; the request's rejection below covers the rest.
      if (error.productId === intent.productId && error.code !== IN_PROGRESS_CODE) failed(error.code);
    }));
    requestPurchase({
      request: { apple: { sku: intent.productId, appAccountToken: intent.appAccountToken } },
      type: kind === "plan" ? "subs" : "in-app",
    }).then((result) => {
      // Purchases arrive through the listener; the return value is a fallback.
      const purchases = Array.isArray(result) ? result : result ? [result] : [];
      for (const purchase of purchases) purchased(purchase);
      if (settled || arrived) return;
      if (kind === "plan" && purchases.some((purchase) => isOtherPlan(purchase, intent.productId))) {
        // A downgrade: Apple answers with the current plan's transaction and switches at the next renewal.
        return finish({ kind: "scheduled" });
      }
      // Nothing of this intent yet (no result, another product, a state StoreKit calls unknown): wait for its event.
      void (session.sleep ?? defaultSleep)(PURCHASE_RESULT_WAIT_MS, wait.signal).then(() => {
        if (!arrived) finish({ kind: "awaiting_approval" });
      });
    }, (error: unknown) => {
      failed(errorCodeOf(error));
    });
  });
}

function isOtherPlan(purchase: Purchase, productId: string): boolean {
  return isApplePurchase(purchase) && purchase.productId !== productId && matrixProductOf(purchase)?.kind === "plan";
}

function outcomeOf(confirmation: AppStoreConfirmation): AppStorePurchaseOutcome {
  switch (confirmation.kind) {
    case "confirmed":
      return { kind: "completed", status: confirmation.status };
    case "refused":
      return { kind: "refused", code: confirmation.code, charged: true };
    default:
      return confirmation.reason === "unclaimed" ? { kind: "needs_restore" } : { kind: "confirming" };
  }
}

/**
 * The subscription StoreKit holds in the Matrix group, sent with a plan
 * change: the server refuses a second plan unless it names the one Apple
 * changes in place.
 */
async function currentPlanTransaction(): Promise<string | undefined> {
  try {
    const held = (await getAvailablePurchases({ onlyIncludeActiveItemsIOS: true }))
      .filter(isApplePurchase)
      .filter((purchase) => matrixProductOf(purchase)?.kind === "plan")
      .sort((left, right) => right.transactionDate - left.transactionDate)[0];
    if (!held) return undefined;
    const original = held.originalTransactionIdentifierIOS ?? held.transactionId;
    return /^[0-9]{1,32}$/.test(original) ? original : undefined;
  } catch (error: unknown) {
    // Without it the server treats this as a first purchase and refuses a second plan.
    logAppStore("entitlements_unavailable", error);
    return undefined;
  }
}

function errorCodeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}
