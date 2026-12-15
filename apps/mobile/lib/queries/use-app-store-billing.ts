import { useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/clerk-expo";
import { useQuery } from "@tanstack/react-query";
import { Platform } from "react-native";

import { loadAppStoreProducts } from "@/lib/app-store/products";
import { isAppStoreRuntime, type AppStoreSession } from "@/lib/app-store/storekit";
import { fetchAppStoreBillingStatus } from "@/lib/requests/app-store";
import { mobileQueryKeys } from "@/lib/requests/query-keys";
import { purchaseMode } from "@/lib/store-policy";

/** StoreKit's prices change rarely; a Billing visit reads them once. */
const PRODUCTS_STALE_MS = 5 * 60_000;

/**
 * Billing status v2 and StoreKit's prices for the signed-in owner, on iOS
 * only (spec 2796): Android and the web keep billing status v1. `session`
 * is what purchases, Restore and Apple's sheet use. `prices: false` skips
 * StoreKit for a screen that only needs to know who bills the plan.
 * `android: true` reads status on Android too, for Delete account: an owner
 * may have bought on an iPhone. Android sells nothing (`purchaseMode`).
 */
export function useAppStoreBilling({ prices = true, android = false }: { prices?: boolean; android?: boolean } = {}) {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  // Clerk wraps getToken anew on every render: read it through a ref.
  const getTokenRef = useRef(getToken);
  useEffect(() => { getTokenRef.current = getToken; }, [getToken]);
  const [session] = useState<AppStoreSession>(() => ({ getToken: () => getTokenRef.current() }));
  const owner = userId ?? "signed-out";
  const enabled = (isAppStoreRuntime() || (android && Platform.OS === "android")) && Boolean(isLoaded && isSignedIn && userId);

  const status = useQuery({
    queryKey: mobileQueryKeys.appStoreBilling(owner),
    enabled,
    queryFn: () => fetchAppStoreBillingStatus(session.getToken),
  });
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
    refetch: () => status.refetch(),
  };
}
