"use client";

import { useSession, useUser } from "@clerk/nextjs";
import { useQuery } from "@tanstack/react-query";
import { accountDevicesRow, sessionDeviceLabel, signInMethodsLabel } from "@matrix-os/contracts/mobile";
import { isSelfHostedRuntime } from "./self-host-mode";

/** M12.10 Account rows from Clerk. Display only, never an authorization source. */
export interface ShellAccount {
  email: string | null;
  signInMethods: string;
  /** Null until Clerk lists this account's sessions, or when it cannot. */
  devices: { count: number; detail: string } | null;
}

const THIS_DEVICE = "This device";

function useSelfHostedShellAccount(): ShellAccount | null {
  return null;
}

function useClerkShellAccount(): ShellAccount | null {
  const { user } = useUser();
  const { session } = useSession();
  const devices = useQuery({
    queryKey: ["shell-account-devices", user?.id ?? "", session?.id ?? ""],
    enabled: Boolean(user),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const sessions = await user!.getSessions();
      return accountDevicesRow(sessions.map((entry) => ({
        current: entry.id === session?.id,
        label: sessionDeviceLabel(entry.latestActivity ?? {}),
      })), THIS_DEVICE);
    },
  });
  if (!user) return null;
  return {
    email: user.primaryEmailAddress?.emailAddress ?? null,
    signInMethods: signInMethodsLabel({ providers: user.externalAccounts.map((account) => account.provider), hasPassword: user.passwordEnabled }),
    devices: devices.data ?? null,
  };
}

/** Chosen once at module load, like useShellProfile: self-hosted documents render without ClerkProvider. */
export const useShellAccount: () => ShellAccount | null = isSelfHostedRuntime() ? useSelfHostedShellAccount : useClerkShellAccount;
