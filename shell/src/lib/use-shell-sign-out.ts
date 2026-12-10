"use client";

import { useAuth } from "@clerk/nextjs";
import { useState } from "react";

import { isSelfHostedRuntime } from "./self-host-mode";
import { clearMatrixAppSession, clerkSignOutWithTimeout, getSignInRedirectUrl, isTimeoutError } from "./sign-out";

export interface ShellSignOut {
  signingOut: boolean;
  error: string | null;
  signOut: () => Promise<void>;
}

const SELF_HOSTED_SIGN_OUT: ShellSignOut = { signingOut: false, error: null, signOut: async () => undefined };

function useSelfHostedShellSignOut(): ShellSignOut {
  return SELF_HOSTED_SIGN_OUT;
}

/**
 * End the Matrix app session first, then Clerk's, then go to sign-in. If the
 * Matrix session cannot be cleared the person stays signed in and is told so;
 * a slow or failed Clerk sign-out still leaves for the sign-in page.
 */
function useClerkShellSignOut(): ShellSignOut {
  const { signOut, getToken } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return {
    signingOut,
    error,
    signOut: async () => {
      if (signingOut) return;
      setSigningOut(true);
      setError(null);
      const redirectUrl = getSignInRedirectUrl();
      try {
        await clearMatrixAppSession(getToken);
      } catch (failure: unknown) {
        console.warn("[auth] Matrix app session sign-out failed", failure instanceof Error ? failure.name : typeof failure);
        setSigningOut(false);
        setError("Sign-out is temporarily unavailable. Try again.");
        return;
      }
      try {
        await clerkSignOutWithTimeout(signOut, redirectUrl);
        window.location.replace(redirectUrl);
      } catch (failure: unknown) {
        if (isTimeoutError(failure)) {
          console.warn("[auth] Clerk sign-out timed out");
        } else {
          console.error("[auth] Clerk sign-out failed", failure instanceof Error ? failure.name : typeof failure);
        }
        window.location.replace(redirectUrl);
      }
    },
  };
}

/** Chosen once at module load, like useShellAuthIdentity: self-hosted documents render without ClerkProvider. */
export const useShellSignOut: () => ShellSignOut = isSelfHostedRuntime() ? useSelfHostedShellSignOut : useClerkShellSignOut;
