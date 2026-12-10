import { useAuth } from "@clerk/clerk-expo";
import { useQuery } from "@tanstack/react-query";

import { useMobileClient } from "@/lib/client";
import type { ThemeChoice } from "@/lib/settings-client";

/** Not in the launch cache allowlist: Settings always reads fresh. */
export const settingsQueryKeys = {
  computers: (owner: string) => ["studio-settings", "computers", owner] as const,
  billing: (owner: string) => ["studio-settings", "billing", owner] as const,
  providers: (owner: string) => ["studio-settings", "providers", owner] as const,
  appearance: (owner: string) => ["studio-settings", "appearance", owner] as const,
  accountDeletion: (owner: string) => ["studio-settings", "account-deletion", owner] as const,
};

export const THEME_LABELS: Record<ThemeChoice, string> = { system: "System", light: "Light", dark: "Dark" };

/** Queries run only when the client has the member (`enabled`); this keeps a manual refetch honest too. */
function need<T>(member: T | undefined): T {
  if (member === undefined) throw new Error("Not available on this computer yet.");
  return member;
}

export function useSettingsOwner(): string {
  const { userId } = useAuth();
  return userId ?? "self-hosted";
}

export function useSettingsComputers() {
  const client = useMobileClient();
  const owner = useSettingsOwner();
  const computers = client.settings?.computers;
  return useQuery({
    queryKey: settingsQueryKeys.computers(owner),
    enabled: Boolean(computers),
    queryFn: () => need(computers).list(),
  });
}

export function useBillingPlan() {
  const client = useMobileClient();
  const owner = useSettingsOwner();
  const billing = client.billing;
  return useQuery({
    queryKey: settingsQueryKeys.billing(owner),
    enabled: Boolean(billing),
    queryFn: () => need(billing).status(),
  });
}

export function useProviderHarnesses() {
  const client = useMobileClient();
  const owner = useSettingsOwner();
  const providers = client.providers;
  return useQuery({
    queryKey: settingsQueryKeys.providers(owner),
    enabled: Boolean(providers),
    queryFn: () => need(providers).snapshot(),
  });
}

export function useAppearanceSettings() {
  const client = useMobileClient();
  const owner = useSettingsOwner();
  const appearance = client.settings?.appearance;
  return useQuery({
    queryKey: settingsQueryKeys.appearance(owner),
    enabled: Boolean(appearance),
    queryFn: () => need(appearance).get(),
  });
}
