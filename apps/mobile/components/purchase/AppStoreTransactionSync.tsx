import { useEffect, useRef } from "react";
import { useAuth } from "@clerk/clerk-expo";

import { startAppStoreTransactionListener } from "@/lib/app-store/listener";

/**
 * Sends StoreKit's unfinished and later transactions (renewals, Ask to Buy
 * approvals, purchases made outside the app) to the server while an owner is
 * signed in. Renders nothing; on iOS only (the listener does nothing
 * elsewhere).
 */
export function AppStoreTransactionSync() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  // Clerk hands out a new getToken every render: read the latest through a ref.
  const tokenRef = useRef(getToken);
  useEffect(() => { tokenRef.current = getToken; }, [getToken]);
  const signedIn = Boolean(isLoaded && isSignedIn);

  useEffect(() => {
    if (!signedIn) return;
    return startAppStoreTransactionListener({ getToken: () => tokenRef.current() });
  }, [signedIn]);

  return null;
}
