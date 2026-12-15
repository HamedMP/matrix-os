import { Alert } from "react-native";

import type { BillingPurchaseResult } from "@/lib/app-store/billing";
import type { AppStorePurchaseOutcome } from "@/lib/app-store/purchase";
import { openLink } from "@/lib/open-link";

const SUPPORT_URL = "mailto:support@matrix-os.com";

/** The sheet that asked last for each running purchase. */
const latestAsker = new WeakMap<Promise<AppStorePurchaseOutcome>, object>();

/**
 * Waits for a purchase's outcome on behalf of one open sheet. A sheet closed
 * and opened again during the purchase, and tapped again, joins the same
 * purchase (purchase.ts); the copy that asked last gets the outcome and the
 * others get null, so its alert, close and refresh run once.
 */
export async function purchaseOutcomeFor(
  purchase: Promise<AppStorePurchaseOutcome>,
  sheet: object,
): Promise<AppStorePurchaseOutcome | null> {
  latestAsker.set(purchase, sheet);
  const outcome = await purchase;
  return latestAsker.get(purchase) === sheet ? outcome : null;
}

/** Says what a purchase from Billing did. A charge the server refused offers Contact support, as 6.4's screen does. */
export function showPurchaseResult(result: BillingPurchaseResult): void {
  if (result.kind === "stay") return;
  if (result.kind !== "support") {
    Alert.alert(result.title, result.message);
    return;
  }
  Alert.alert(result.title, result.message, [
    { text: "Not now", style: "cancel" },
    {
      text: "Contact support",
      onPress: () => void openLink(SUPPORT_URL),
    },
  ]);
}
