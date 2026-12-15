import { Linking } from "react-native";
import { showManageSubscriptionsIOS } from "expo-iap";

import { connectToAppStore, isAppStoreRuntime, logAppStore } from "./storekit";

/** Apple's subscriptions page, for when the in-app sheet cannot open. */
const APPLE_SUBSCRIPTIONS_URL = "https://apps.apple.com/account/subscriptions";

/**
 * Opens Apple's manage-subscriptions sheet (7.1 Manage subscription, 7.3a
 * Update payment method, 7.7): cancel, change payment, or turn renewal off.
 * Resolves when the sheet closes. iOS only.
 */
export async function openAppStoreSubscriptions(): Promise<void> {
  if (!isAppStoreRuntime()) return;
  try {
    await connectToAppStore();
    await showManageSubscriptionsIOS();
  } catch (error: unknown) {
    logAppStore("manage_subscriptions_failed", error);
    await Linking.openURL(APPLE_SUBSCRIPTIONS_URL).catch((linkError: unknown) => logAppStore("manage_subscriptions_link_failed", linkError));
  }
}
