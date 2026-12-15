import { getPendingTransactionsIOS, purchaseUpdatedListener } from "expo-iap";

import { confirmAppStoreTransaction } from "./confirm";
import { connectToAppStore, isApplePurchase, isAppStoreRuntime, logAppStore, type AppStoreSession } from "./storekit";

/**
 * Confirms what StoreKit hands the app outside a purchase: transactions left
 * unfinished (the app closed before the server answered), renewals, Ask to Buy
 * approvals and purchases made outside the app. Later ones arrive through
 * Transaction.updates; the unfinished ones are sent once after subscribing,
 * so nothing delivered in between is missed. Returns the call that stops
 * listening.
 *
 * Every StoreKit call stays inside the try: a build without the native
 * module (an older dev client) must keep running, only without purchases.
 */
export function startAppStoreTransactionListener(session: AppStoreSession): () => void {
  if (!isAppStoreRuntime()) return () => undefined;
  let stopped = false;
  let subscription: { remove(): void } | null = null;

  void (async () => {
    try {
      await connectToAppStore();
      if (stopped) return;
      subscription = purchaseUpdatedListener((purchase) => {
        if (stopped || !isApplePurchase(purchase) || purchase.purchaseState !== "purchased") return;
        void confirmAppStoreTransaction(purchase, session);
      });
      const unfinished = (await getPendingTransactionsIOS())
        .filter((purchase) => isApplePurchase(purchase) && purchase.purchaseState === "purchased");
      if (stopped) return;
      // Each transaction is confirmed on its own; one slow answer does not hold up the rest.
      await Promise.all(unfinished.map((purchase) => confirmAppStoreTransaction(purchase, session)));
    } catch (error: unknown) {
      // Whatever is left unfinished is handed over again at the next launch.
      logAppStore("listener_failed", error);
    }
  })();

  return () => {
    stopped = true;
    subscription?.remove();
    subscription = null;
  };
}
