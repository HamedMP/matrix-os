import { getPendingTransactionsIOS, purchaseUpdatedListener } from "expo-iap";

import { confirmAppStoreTransaction } from "./confirm";
import { expectKeptPlanIntent, giveBackUnbought, readKeptPlanIntents } from "./kept-intent";
import { isAppStorePurchaseRunning } from "./purchase";
import { connectToAppStore, isApplePurchase, isAppStoreRuntime, logAppStore, type AppStoreSession } from "./storekit";

/**
 * Confirms what StoreKit hands the app outside a purchase: transactions left
 * unfinished (the app closed before the server answered), renewals, Ask to Buy
 * approvals and purchases made outside the app. Later ones arrive through
 * Transaction.updates; the unfinished ones are sent once after subscribing,
 * so nothing delivered in between is missed. Returns the call that stops
 * listening.
 *
 * The plan intents kept for this account are expected first, oldest first so
 * the newest wins for a product, so a purchase Apple finishes now (an Ask to
 * Buy approval) is sent with its intent. Then the newest is given back when
 * StoreKit never charged it but giving it back got no answer, or when the app
 * closed before Apple's sheet answered and StoreKit holds nothing unfinished;
 * the one held again next may be given back too. The closed sheet is a guess:
 * an empty list shows Apple charged nothing yet, not that it never will (a
 * purchase sent for approval just before the app closed can still arrive),
 * and such a purchase then arrives with no hold. An intent StoreKit answered
 * for in any other way is held for its day.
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
      const kept = await readKeptPlanIntents(session);
      if (stopped) return;
      for (const intent of [...kept].reverse()) expectKeptPlanIntent(session, intent);
      subscription = purchaseUpdatedListener((purchase) => {
        if (stopped || !isApplePurchase(purchase) || purchase.purchaseState !== "purchased") return;
        void confirmAppStoreTransaction(purchase, session);
      });
      const held = (await getPendingTransactionsIOS()).filter(isApplePurchase);
      const unfinished = held.filter((purchase) => purchase.purchaseState === "purchased");
      if (stopped) return;
      const nothingUnfinished = held.length === 0;
      await giveBackUnbought(session, (intent) => intent.state === "open" && nothingUnfinished && !isAppStorePurchaseRunning());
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
