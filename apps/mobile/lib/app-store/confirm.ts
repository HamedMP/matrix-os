import { finishTransaction, type PurchaseIOS } from "expo-iap";
import { MATRIX_APP_STORE_MAX_SIGNED_TRANSACTION_LENGTH } from "@matrix-os/contracts";

import { postAppStoreTransaction, type AppStoreFailureCode } from "@/lib/requests/app-store";
import { defaultSleep, logAppStore, matrixProductOf, sameAppAccountToken, signedTransactionOf, type AppStoreSession } from "./storekit";

/**
 * What the server said about one StoreKit transaction.
 * - `confirmed`: the server applied it (or had already); it is finished.
 * - `unconfirmed`: it stays unfinished, so StoreKit hands it over again at
 *   the next launch. `unclaimed` waits for Restore, `pending` for support,
 *   `unavailable` for the server to come back.
 * - `refused`: the server will not apply it for this owner; it stays
 *   unfinished too, because Apple has charged.
 */
export type AppStoreConfirmation =
  | { kind: "confirmed"; status: "active" | "credited" | "already_processed" }
  | { kind: "unconfirmed"; reason: "unclaimed" | "pending" | "unavailable" }
  | { kind: "refused"; code: AppStoreFailureCode };

/** Waits before each retry while the server is unreachable: about 15 s in all (6.4 "Confirming purchase"). */
export const CONFIRM_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000] as const;

export interface ConfirmOptions {
  /** False asks the server once: Restore's follow-up, which may already know the item waits. */
  retry?: boolean;
}

/** Transactions being confirmed right now; an entry leaves when its request settles. */
const inFlight = new Map<string, Promise<AppStoreConfirmation>>();
/**
 * A purchase the app started. `onConfirmed` runs once the server applied its
 * transaction (a plan's kept intent is then forgotten).
 */
export interface ExpectedPurchase {
  appAccountToken: string;
  intentId: string;
  onConfirmed?: () => Promise<void> | void;
}

/** Purchases the app started, by catalog product (six at most): their transaction is sent with its intent. */
const expected = new Map<string, ExpectedPurchase>();

/**
 * Remembers a purchase the app started, so its transaction is confirmed with
 * its intent whichever listener hears it first: during the purchase, and
 * after it while Apple has not finished it (Ask to Buy, a late answer, the
 * next launch). Returns the call that forgets it.
 */
export function expectAppStorePurchase(productId: string, intent: ExpectedPurchase): () => void {
  expected.set(productId, intent);
  return () => {
    if (expected.get(productId) === intent) expected.delete(productId);
  };
}

/**
 * Sends one StoreKit transaction to the server and finishes it only once the
 * server answers `active`, `credited` or `already_processed`. Each
 * transaction is sent by one caller at a time.
 */
export function confirmAppStoreTransaction(purchase: PurchaseIOS, session: AppStoreSession, options: ConfirmOptions = {}): Promise<AppStoreConfirmation> {
  const running = inFlight.get(purchase.transactionId);
  if (running) return running;
  const confirmation = confirm(purchase, session, options).finally(() => inFlight.delete(purchase.transactionId));
  inFlight.set(purchase.transactionId, confirmation);
  return confirmation;
}

async function confirm(purchase: PurchaseIOS, session: AppStoreSession, options: ConfirmOptions): Promise<AppStoreConfirmation> {
  const signedTransaction = signedTransactionOf(purchase);
  const product = matrixProductOf(purchase);
  // Not ours to confirm (another app's product) or nothing signed to send.
  if (!product || !signedTransaction || signedTransaction.length > MATRIX_APP_STORE_MAX_SIGNED_TRANSACTION_LENGTH) {
    logAppStore("transaction_skipped");
    return { kind: "refused", code: "invalid_purchase" };
  }
  const intent = expected.get(purchase.productId);
  const intentId = intent && sameAppAccountToken(intent.appAccountToken, purchase.appAccountToken) ? intent.intentId : undefined;
  const sleep = session.sleep ?? defaultSleep;
  const delays: readonly number[] = options.retry === false ? [] : CONFIRM_RETRY_DELAYS_MS;

  for (let attempt = 0; ; attempt += 1) {
    const answer = await postAppStoreTransaction(session.getToken, { signedTransaction, ...(intentId ? { intentId } : {}) });
    if (answer.ok) {
      const { status } = answer.value;
      if (status === "unclaimed" || status === "pending") return { kind: "unconfirmed", reason: status };
      if (status === "unknown") {
        // A status from a newer server: the transaction waits, unfinished, for a build that knows it.
        logAppStore("transaction_status_unknown");
        return { kind: "unconfirmed", reason: "pending" };
      }
      try {
        await finishTransaction({ purchase, isConsumable: product.kind === "credit" });
      } catch (error: unknown) {
        // The server has it; StoreKit hands it over again and the server answers already_processed.
        logAppStore("finish_failed", error);
      }
      if (intentId && intent) await settled(purchase.productId, intent);
      return { kind: "confirmed", status };
    }
    // Too many requests this hour: waiting seconds will not help, the next launch will.
    if (answer.code === "rate_limited") return { kind: "unconfirmed", reason: "unavailable" };
    // Only a refusal that names its code is final; a server error is retried (requests/app-store.ts).
    if (answer.code !== "unavailable") return { kind: "refused", code: answer.code };
    const delay = delays[attempt];
    if (delay === undefined) return { kind: "unconfirmed", reason: "unavailable" };
    await sleep(delay);
  }
}

/** The intent's purchase is applied: later transactions of this product (renewals) go without it. */
async function settled(productId: string, intent: ExpectedPurchase): Promise<void> {
  if (expected.get(productId) === intent) expected.delete(productId);
  try {
    await intent.onConfirmed?.();
  } catch (error: unknown) {
    logAppStore("intent_settle_failed", error);
  }
}
