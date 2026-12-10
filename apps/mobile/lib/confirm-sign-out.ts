import { Alert } from "react-native";

import { resetAnalytics } from "@/lib/analytics";
import { signOutWithNotifications } from "@/lib/notifications/sign-out";
import { clearAllScrollback } from "@/lib/terminal-scrollback";

type SignOutInput = Parameters<typeof signOutWithNotifications>[0];

/** Asks first, then signs out of this phone (push registration included) and calls `onSignedOut`. */
export function confirmSignOut(input: SignOutInput & { onSignedOut: () => void }): void {
  const { onSignedOut, ...signOut } = input;
  Alert.alert("Sign out?", "You’ll return to the sign-in screen.", [
    { text: "Cancel", style: "cancel" },
    {
      text: "Sign out",
      style: "destructive",
      onPress: () => {
        clearAllScrollback();
        resetAnalytics();
        void signOutWithNotifications(signOut)
          .then(onSignedOut)
          .catch((error: unknown) => {
            console.warn("[mobile] sign-out failed", error instanceof Error ? error.name : "unknown");
            Alert.alert("Sign out failed", "Try again in a moment.");
          });
      },
    },
  ]);
}
