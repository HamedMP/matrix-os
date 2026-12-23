import { useEffect } from "react";
import { useAuth } from "@clerk/clerk-expo";

import { startAppStoreTransactionListener } from "@/lib/app-store/listener";
import { useAppStoreSession } from "@/lib/app-store/session";

/**
 * Sends StoreKit's unfinished and later transactions (renewals, Ask to Buy
 * approvals, purchases made outside the app) to the server while an owner is
 * signed in. Renders nothing; on iOS only (the listener does nothing
 * elsewhere).
 */
export function AppStoreTransactionSync() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const session = useAppStoreSession();
  const signedIn = Boolean(isLoaded && isSignedIn);

  // Started again for each account: the plan intent it expects is that account's.
  useEffect(() => {
    if (!signedIn || !userId) return;
    return startAppStoreTransactionListener(session);
  }, [signedIn, userId, session]);

  return null;
}
