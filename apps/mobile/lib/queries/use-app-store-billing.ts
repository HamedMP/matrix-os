import { useAuth } from "@clerk/clerk-expo";
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AppState, Platform } from "react-native";

import { accountToken } from "@/lib/app-store/account-token";
import { nextCatchUpCheck } from "@/lib/app-store/catch-up";
import { openAppStoreSubscriptions } from "@/lib/app-store/manage";
import { loadAppStoreProducts } from "@/lib/app-store/products";
import { useAppStoreSession } from "@/lib/app-store/session";
import { isAppStoreRuntime } from "@/lib/app-store/storekit";
import { fetchAppStoreBillingStatus } from "@/lib/requests/app-store";
import { mobileQueryKeys } from "@/lib/requests/query-keys";
import { purchaseMode } from "@/lib/store-policy";

/** StoreKit's prices change rarely; a Billing visit reads them once. */
const PRODUCTS_STALE_MS = 5 * 60_000;

/**
 * Billing status v3 and StoreKit's prices for the signed-in owner, on iOS
 * only (spec 2796): Android and the web keep billing status v1. `session`
 * is what purchases, Restore and Apple's sheet use. `prices: false` skips
 * StoreKit for a screen that only needs to know who bills the plan.
 * `android: true` reads status on Android too, for Delete account: an owner
 * may have bought on an iPhone. Android sells nothing (`purchaseMode`).
 *
 * The plan can change outside this app, so status is read each time a screen
 * opens and each time the app comes back to the foreground. After a change
 * the owner made from here it is read a few more times (`catch-up.ts`).
 */
export function useAppStoreBilling({ prices = true, android = false }: { prices?: boolean; android?: boolean } = {}) {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const session = useAppStoreSession();
  const client = useQueryClient();
  const owner = userId ?? "signed-out";
  const enabled = (isAppStoreRuntime() || (android && Platform.OS === "android")) && Boolean(isLoaded && isSignedIn && userId);

  // Kept beside the answer, so a page opened again goes on catching up, and only for this owner.
  const changedAtKey = mobileQueryKeys.appStoreChangedAt(owner);
  const status = useQuery({
    queryKey: mobileQueryKeys.appStoreBilling(owner),
    enabled,
    queryFn: () => fetchAppStoreBillingStatus(accountToken(session.getToken, owner)),
    refetchOnMount: "always",
    refetchInterval: () => nextCatchUpCheck(client.getQueryData<number>(changedAtKey), Date.now()),
    refetchIntervalInBackground: false,
  });
  const { refetch } = status;
  useEffect(() => {
    if (!enabled) return;
    const subscription = AppState.addEventListener("change", (state) => {
      // Every open page hears this; they share one request.
      if (state === "active") void refetch({ cancelRefetch: false });
    });
    return () => subscription.remove();
  }, [enabled, refetch]);
  // The one store policy: only an App Store build where the server sells may show a price or a purchase.
  const offer = purchaseMode({ canPurchaseInApp: status.data?.canPurchaseInApp }) === "app_store" ? status.data?.appStoreOffer ?? null : null;
  const products = useQuery({
    queryKey: [...mobileQueryKeys.appStoreProducts(owner), offer],
    enabled: enabled && prices && offer !== null,
    staleTime: PRODUCTS_STALE_MS,
    queryFn: () => loadAppStoreProducts(offer!),
  });

  return {
    enabled,
    session,
    status: status.data ?? null,
    /** True until status answers; prices may follow later. */
    isPending: enabled && status.isPending,
    isError: status.isError,
    products: products.data ?? null,
    /** The App Store's purchases are on sale to this owner right now. */
    canPurchase: offer !== null,
    refetch: () => refetch(),
    planMayHaveChanged,
    /** Apple's subscription sheet; what the owner did there shows here by itself. */
    manageSubscription: () => openAppStoreSubscriptions().then(planMayHaveChanged),
  };

  /** The owner changed the plan with Apple, or may have: reads status now and until the platform has heard too. */
  function planMayHaveChanged() {
    client.setQueryData(changedAtKey, Date.now());
    return refetch();
  }
}
