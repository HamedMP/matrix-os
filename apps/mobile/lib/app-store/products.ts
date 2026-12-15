import { fetchProducts } from "expo-iap";
import type { MatrixAppStoreOffer } from "@matrix-os/contracts";

import { connectToAppStore, isAppStoreRuntime } from "./storekit";

type OfferedPlan = MatrixAppStoreOffer["plans"][number];
type OfferedPack = MatrixAppStoreOffer["creditPacks"][number];

/** What the paywall shows: the server's offer with StoreKit's localized price. */
export interface AppStoreProducts {
  plans: Array<OfferedPlan & { displayPrice: string }>;
  creditPacks: Array<OfferedPack & { displayPrice: string }>;
}

/**
 * Prices always come from StoreKit, never from our server. A product the
 * server offers but StoreKit does not return is left out; none at all is
 * 6.7a "Plans didn't load". Throws when StoreKit cannot be reached.
 */
export async function loadAppStoreProducts(offer: MatrixAppStoreOffer): Promise<AppStoreProducts> {
  if (!isAppStoreRuntime()) return { plans: [], creditPacks: [] };
  await connectToAppStore();
  const [plans, packs] = await Promise.all([
    pricesFor(offer.plans.map((plan) => plan.productId), "subs"),
    pricesFor(offer.creditPacks.map((pack) => pack.productId), "in-app"),
  ]);
  return {
    plans: offer.plans.flatMap((plan) => {
      const displayPrice = plans.get(plan.productId);
      return displayPrice ? [{ ...plan, displayPrice }] : [];
    }),
    creditPacks: offer.creditPacks.flatMap((pack) => {
      const displayPrice = packs.get(pack.productId);
      return displayPrice ? [{ ...pack, displayPrice }] : [];
    }),
  };
}

async function pricesFor(skus: string[], type: "subs" | "in-app"): Promise<Map<string, string>> {
  if (skus.length === 0) return new Map();
  const products = await fetchProducts({ skus, type });
  const prices = new Map<string, string>();
  for (const product of products ?? []) {
    if ("id" in product && typeof product.displayPrice === "string") prices.set(product.id, product.displayPrice);
  }
  return prices;
}
