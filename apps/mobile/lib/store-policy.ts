import { Platform } from "react-native";

/**
 * Store policy for purchases — the single place that decides how this build
 * may sell (spec 2796).
 *
 * - `app_store`: Native Mobile on iOS sells plans and credit through StoreKit,
 *   only while the server reports `canPurchaseInApp` (capability AND the
 *   `app-store-purchases` flag).
 * - `external`: the web build keeps links to plans, checkout and the portal.
 * - `none`: Android, iOS while purchases are off, and unknown platforms show
 *   no price, purchase or external purchase link.
 *
 * Screens ask this helper instead of checking `Platform.OS` themselves.
 */
export type PurchaseMode = "app_store" | "external" | "none";

export function purchaseMode({ platform = Platform.OS, canPurchaseInApp }: {
  platform?: typeof Platform.OS;
  canPurchaseInApp: boolean | undefined;
}): PurchaseMode {
  if (platform === "web") return "external";
  if (platform === "ios" && canPurchaseInApp === true) return "app_store";
  return "none";
}

/** Whether this build may link to, or encourage, paying outside the app. */
export function allowsExternalPurchaseLinks(platform: typeof Platform.OS = Platform.OS): boolean {
  return purchaseMode({ platform, canPurchaseInApp: false }) === "external";
}
