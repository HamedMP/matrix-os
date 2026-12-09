"use client";
import { useCallback } from "react";
import { useClerk, useUser } from "@clerk/nextjs";
import { AccountPage } from "@matrix-os/ui/settings";
import { getGatewayUrl } from "@/lib/gateway";

const PROVIDER_LABELS: Record<string, string> = { google: "Google", oauth_google: "Google", github: "GitHub", oauth_github: "GitHub" };

/** Web · Settings · Account (spec 2792 LC-21, Figma 3g.15 and L13.1). Hosted only: it reads Clerk. */
export function AccountStudioPage() {
  const { user, isLoaded } = useUser();
  const clerk = useClerk();
  const loadReadiness = useCallback(async (signal: AbortSignal) => {
    const response = await fetch(`${getGatewayUrl()}/api/account/sign-out-readiness`, {
      credentials: "include", cache: "no-store", signal,
    });
    if (!response.ok) throw new Error(`Sign-out readiness unavailable (${response.status})`);
    return response.json();
  }, []);
  if (!isLoaded || !user) return null;
  const provider = user.externalAccounts[0]?.provider;
  return (
    <AccountPage
      identity={{
        name: user.fullName || user.username || "Your account",
        email: user.primaryEmailAddress?.emailAddress ?? null,
        avatarUrl: user.imageUrl || null,
        signInMethod: provider ? PROVIDER_LABELS[provider] ?? null : "Email code",
      }}
      deviceLabel="This browser"
      onManageAccount={() => clerk.openUserProfile()}
      loadReadiness={loadReadiness}
      onSignOut={() => clerk.signOut({ redirectUrl: "/" })}
      onDeleteAccount={() => window.location.assign("/account/delete")}
    />
  );
}
