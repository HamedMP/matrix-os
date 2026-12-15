import {
  getAvailablePurchases,
  getPendingTransactionsIOS,
  restorePurchases,
  type PurchaseIOS,
} from "expo-iap";
import { MATRIX_APP_STORE_MAX_RESTORED_TRANSACTIONS, MATRIX_APP_STORE_MAX_SIGNED_TRANSACTION_LENGTH } from "@matrix-os/contracts";

import { restoreAppStoreTransactions, type AppStoreFailureCode } from "@/lib/requests/app-store";
import { confirmAppStoreTransaction } from "./confirm";
import { connectToAppStore, isApplePurchase, isAppStoreRuntime, logAppStore, matrixProductOf, signedTransactionOf, type AppStoreSession } from "./storekit";

/** Counts only (6.6): `pending` purchases finish later, `linkedElsewhere` belong to another Matrix account. */
export type AppStoreRestoreOutcome =
  | { kind: "restored"; restored: number; linkedElsewhere: number; nothingFound: number; pending: number }
  | { kind: "refused"; code: AppStoreFailureCode }
  | { kind: "failed" }
  | { kind: "unavailable" };

/** How many of Restore's follow-up confirmations run at once. */
export const RESTORE_CONFIRMATIONS_AT_ONCE = 3;

/**
 * Restore purchases: tapping it is the owner's consent to claim a purchase
 * that has no token yet (bought outside the app). Sends the current
 * entitlements and the unfinished transactions (at most 20, unfinished
 * first), then asks the transactions route once about each unfinished one it
 * sent, a few at a time: the claimed ones are finished, and the rest (the
 * ones Restore counted as pending among them) stay for the next launch
 * without retries spending the hourly limit.
 */
export async function restoreAppStorePurchases(session: AppStoreSession): Promise<AppStoreRestoreOutcome> {
  if (!isAppStoreRuntime()) return { kind: "unavailable" };
  let unfinished: PurchaseIOS[];
  let entitlements: PurchaseIOS[];
  try {
    if (!await connectToAppStore()) {
      logAppStore("not_connected");
      return { kind: "failed" };
    }
    try {
      // Asks Apple for this Apple ID's purchases; it may show an App Store sign-in.
      await restorePurchases();
    } catch (error: unknown) {
      logAppStore("sync_failed", error);
    }
    unfinished = (await getPendingTransactionsIOS()).filter(isApplePurchase);
    entitlements = (await getAvailablePurchases({ onlyIncludeActiveItemsIOS: true })).filter(isApplePurchase);
  } catch (error: unknown) {
    logAppStore("restore_read_failed", error);
    return { kind: "failed" };
  }

  // Unfinished first: they are the ones only Restore can claim.
  const unfinishedIds = new Set(unfinished.map((purchase) => purchase.transactionId));
  const seen = new Set<string>();
  const signedTransactions: string[] = [];
  const followUps: PurchaseIOS[] = [];
  for (const purchase of [...unfinished, ...entitlements]) {
    if (signedTransactions.length === MATRIX_APP_STORE_MAX_RESTORED_TRANSACTIONS) break;
    const signed = signedTransactionOf(purchase);
    // One the server cannot accept would refuse the whole request; the launch listener skips it too.
    if (!signed || signed.length > MATRIX_APP_STORE_MAX_SIGNED_TRANSACTION_LENGTH) continue;
    if (!matrixProductOf(purchase) || seen.has(purchase.transactionId)) continue;
    seen.add(purchase.transactionId);
    signedTransactions.push(signed);
    if (unfinishedIds.has(purchase.transactionId) && purchase.purchaseState === "purchased") followUps.push(purchase);
  }
  if (signedTransactions.length === 0) return { kind: "restored", restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0 };

  const answer = await restoreAppStoreTransactions(session.getToken, { signedTransactions });
  if (!answer.ok) return { kind: "refused", code: answer.code };
  await eachAtMost(RESTORE_CONFIRMATIONS_AT_ONCE, followUps, (purchase) => confirmAppStoreTransaction(purchase, session, { retry: false }));
  return { kind: "restored", ...answer.value };
}

/** Runs `work` over `items`, at most `limit` at a time. */
async function eachAtMost<T>(limit: number, items: readonly T[], work: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next]!;
      next += 1;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}
