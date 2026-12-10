"use client";

import { useUser } from "@clerk/nextjs";
import { isSelfHostedRuntime } from "./self-host-mode";

/** Who is signed in, for profile cards (M12.2). Never an authorization source. */
export interface ShellProfile {
  name: string | null;
  email: string | null;
  /** Self-hosted documents have no Clerk session to end. */
  canSignOut: boolean;
}

const SELF_HOSTED_PROFILE: ShellProfile = { name: null, email: null, canSignOut: false };

function useSelfHostedShellProfile(): ShellProfile {
  return SELF_HOSTED_PROFILE;
}

function useClerkShellProfile(): ShellProfile {
  const { user } = useUser();
  return {
    name: user?.fullName ?? user?.firstName ?? user?.username ?? null,
    email: user?.primaryEmailAddress?.emailAddress ?? null,
    canSignOut: true,
  };
}

/** Chosen once at module load, like useShellAuthIdentity: self-hosted documents render without ClerkProvider. */
export const useShellProfile: () => ShellProfile = isSelfHostedRuntime() ? useSelfHostedShellProfile : useClerkShellProfile;
