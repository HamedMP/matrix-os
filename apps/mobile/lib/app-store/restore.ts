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

/**
 * Counts only (6.6): `pending` purchases finish later, `linkedElsewhere`
 * belong to another Matrix account, `notApplied` are charges Apple took that
 * this account could not take (support settles them), and `unclaimed` have no
 * account yet and stayed so (the owner said no, or was not asked).
 */
export type AppStoreRestoreOutcome =
  | { kind: "restored"; restored: number; linkedElsewhere: number; nothingFound: number; pending: number; notApplied: number; unclaimed: number }
  | { kind: "refused"; code: AppStoreFailureCode }
  | { kind: "failed" }
  | { kind: "unavailable" };

export interface RestoreOptions {
  /**
   * Asks the owner, naming the signed-in account, whether purchases that
   * have no account yet may be linked to it. Only a yes sends Restore again
   * with consent; the link can't be undone in the app.
   */
  confirmClaim?: () => Promise<boolean>;
}

const NOTHING = { restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0 } as const;

/** How many of Restore's follow-up confirmations run at once. */
export const RESTORE_CONFIRMATIONS_AT_ONCE = 3;

/**
 * Restore purchases. Sends the current entitlements and the unfinished
 * transactions (at most 20, unfinished first): the server applies those
 * already tied to this account and counts the ones with no account as
 * unclaimed, linking nothing. Only when the owner agrees (`confirmClaim`) is
 * Restore sent again with consent, which links them. Then it asks the
 * transactions route once about each unfinished one it sent, a few at a time:
 * the applied ones are finished, and the rest stay for the next launch
 * without retries spending the hourly limit.
 */
export async function restoreAppStorePurchases(session: AppStoreSession, options: RestoreOptions = {}): Promise<AppStoreRestoreOutcome> {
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
  if (signedTransactions.length === 0) return { kind: "restored", ...NOTHING };

  let answer = await restoreAppStoreTransactions(session.getToken, { signedTransactions });
  if (!answer.ok) return { kind: "refused", code: answer.code };
  if (answer.value.unclaimed > 0 && options.confirmClaim && await options.confirmClaim()) {
    answer = await restoreAppStoreTransactions(session.getToken, { signedTransactions, claim: true });
    if (!answer.ok) return { kind: "refused", code: answer.code };
  }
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
