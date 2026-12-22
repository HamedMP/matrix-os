import { Alert } from "react-native";

import type { AppStoreSession } from "@/lib/app-store/storekit";

/**
 * Restore's question before it links App Store purchases that have no Matrix
 * account yet to the signed-in one (spec 2796, binding). It names the account
 * and says the link can't be undone in the app. Only Restore answers yes;
 * Cancel, or dismissing the alert, changes nothing.
 */
export function askToClaimPurchases(session: AppStoreSession): Promise<boolean> {
  const email = session.account?.()?.email ?? null;
  const account = email ?? "the account you’re signed in to";
  return new Promise((resolve) => {
    Alert.alert(
      "Restore to this account?",
      `These App Store purchases aren’t linked to a Matrix account yet. Restoring links them to ${account}. You can’t move them to another account in the app afterwards.`,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: "Restore", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
