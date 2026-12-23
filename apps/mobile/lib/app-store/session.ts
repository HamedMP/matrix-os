import { useEffect, useRef, useState } from "react";
import { getClerkInstance, useAuth } from "@clerk/clerk-expo";

import { logAppStore, type AppStoreSession } from "./storekit";

/**
 * The App Store session for the signed-in Matrix account: one object for the
 * screen's life that reads Clerk's latest token and user ID (Clerk wraps
 * getToken anew on every render). Purchases keep their plan intent per user
 * ID; Restore names the account's email before it links a purchase.
 */
export function useAppStoreSession(): AppStoreSession {
  const { getToken, userId } = useAuth();
  const latest = useRef({ getToken, userId });
  useEffect(() => { latest.current = { getToken, userId }; }, [getToken, userId]);
  const [session] = useState<AppStoreSession>(() => ({
    getToken: () => latest.current.getToken(),
    account: () => (latest.current.userId ? { userId: latest.current.userId, email: signedInEmail() } : null),
  }));
  return session;
}

/** The signed-in user's primary email, read when Restore asks; null when Clerk has none to give. */
function signedInEmail(): string | null {
  try {
    return getClerkInstance().user?.primaryEmailAddress?.emailAddress ?? null;
  } catch (error: unknown) {
    logAppStore("account_email_unavailable", error);
    return null;
  }
}
