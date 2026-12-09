import { createContext, useContext, type ReactNode } from "react";
import type { ProviderAccessSource, ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { useLocalObservationExpiry } from "../local-observation-expiry.js";
import { nativeClaudeAuthenticationExpiry } from "../agents-providers/legacy-claude-connection.js";
import type { AccountObservation } from "./AccountQuotaList.js";

type Observations = Readonly<Record<string, AccountObservation>>;
const ObservationContext = createContext<Observations | undefined>(undefined);
/** The snapshot and clock the observations were read at, for the all-accounts list (5.5). */
const SnapshotContext = createContext<{ snapshot: ProviderSettingsSnapshot; now: number } | undefined>(undefined);

function deadlines(source: ProviderAccessSource) {
  return source.usage.kind === "subscription_allowance"
    ? [source.usage.resetsAt, source.readiness.staleAfter, source.localObservation?.staleAfter]
    : [];
}

export function providerPoolObservations(snapshot: ProviderSettingsSnapshot, now: number): Observations {
  const observations: Record<string, AccountObservation> = Object.create(null);
  for (const source of snapshot.accessSources) {
    const { usage } = source;
    if (source.kind !== "provider_account" || (source.fundingKind !== "owner_subscription" && source.fundingKind !== "owner_account")
        || usage.kind !== "subscription_allowance" || usage.state !== "current"
        || !(Date.parse(usage.asOf) <= now)
        || deadlines(source).some(until => until != null && !(now < Date.parse(until)))) continue;
    const account = snapshot.accounts.find(item => item.id === source.accountId);
    if (account?.authState !== "authenticated" || account.accessSourceId !== source.id
        || account.providerId !== source.providerId) continue;

    const identityExpiry = nativeClaudeAuthenticationExpiry(account);
    if (identityExpiry && now >= Date.parse(identityExpiry)) continue;

    const percent = usage.usedBasisPoints / 100;
    observations[account.id] = { windows: [{ label: "Allowance", percent, detail: Math.round(percent) + "% used", resetsAt: usage.resetsAt }] };
  }
  return observations;
}

export function ProviderPoolObservations({ snapshot, children }: { snapshot: ProviderSettingsSnapshot; children: ReactNode }) {
  const now = useLocalObservationExpiry([
    ...snapshot.accessSources.flatMap(deadlines), ...snapshot.accounts.map(nativeClaudeAuthenticationExpiry),
  ]);
  return <SnapshotContext.Provider value={now === null ? undefined : { snapshot, now }}>
    <ObservationContext.Provider value={now === null ? undefined : providerPoolObservations(snapshot, now)}>
      {children}
    </ObservationContext.Provider>
  </SnapshotContext.Provider>;
}

export function useProviderPoolObservations() {
  return useContext(ObservationContext);
}

export function useProviderSnapshot() {
  return useContext(SnapshotContext);
}
