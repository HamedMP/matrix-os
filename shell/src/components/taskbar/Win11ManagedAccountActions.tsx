"use client";

import { useState } from "react";
import { useAuth, useClerk } from "@clerk/nextjs";
import { Loader2Icon, LogOutIcon, LinkIcon, UserIcon } from "@/lib/hugeicons";
import {
  clearMatrixAppSession,
  clerkSignOutWithTimeout,
  getSignInRedirectUrl,
  isTimeoutError,
} from "@/lib/sign-out";

export function Win11ManagedAccountActions({ onClose }: { onClose: () => void }) {
  const { isLoaded, isSignedIn, signOut, getToken } = useAuth();
  const clerk = useClerk();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  if (!isLoaded || !isSignedIn) return null;

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    const redirectUrl = getSignInRedirectUrl();
    try {
      await clearMatrixAppSession(getToken);
    } catch (error: unknown) {
      console.warn("[auth] Matrix app session sign-out failed", error instanceof Error ? error.name : typeof error);
      setSigningOut(false);
      setSignOutError("Sign-out is temporarily unavailable. Try again.");
      return;
    }
    try {
      await clerkSignOutWithTimeout(signOut, redirectUrl);
      window.location.replace(redirectUrl);
    } catch (error: unknown) {
      if (isTimeoutError(error)) {
        console.warn("[auth] Clerk sign-out timed out");
      } else {
        console.error("[auth] Clerk sign-out failed", error instanceof Error ? error.name : typeof error);
      }
      window.location.replace(redirectUrl);
    }
  }

  return (
    <>
      <button
        type="button"
        role="menuitem"
        className="win11-power-flyout-item"
        onClick={() => {
          onClose();
          clerk.openUserProfile();
        }}
      >
        <UserIcon aria-hidden="true" />
        <span>Manage account</span>
      </button>
      <a role="menuitem" className="win11-power-flyout-item" href="https://app.matrix-os.com/account/delete" target="_blank" rel="noreferrer" onClick={onClose}>
        <UserIcon aria-hidden="true" />
        <span>Account data and deletion</span>
      </a>
      <a role="menuitem" className="win11-power-flyout-item" href="https://app.matrix-os.com/auth/device/apps" target="_blank" rel="noreferrer" onClick={onClose}>
        <LinkIcon aria-hidden="true" />
        <span>Connected apps</span>
      </a>
      <button
        type="button"
        role="menuitem"
        className="win11-power-flyout-item"
        disabled={signingOut}
        aria-busy={signingOut}
        onClick={() => void handleSignOut()}
      >
        {signingOut ? (
          <Loader2Icon className="win11-spin" aria-hidden="true" />
        ) : (
          <LogOutIcon aria-hidden="true" />
        )}
        <span>{signingOut ? "Signing out…" : "Sign out"}</span>
      </button>
      {signOutError ? <p role="alert" className="px-3 py-1 text-xs text-destructive">{signOutError}</p> : null}
    </>
  );
}
