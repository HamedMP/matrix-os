import type { Kysely } from "kysely";
import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import type { PoolMember } from "@matrix-os/contracts/ai-accounts";
import type { FleetAccount } from "@matrix-os/contracts/agents-mission";
import type { ProviderSnapshotReadOptions } from "../ai-providers/snapshot-read-options.js";
import type { ReadMissionFleetAccounts } from "../agents/mission/fleet-accounts.js";
import { AccountPoolRepository } from "./repository.js";

const FLEET_OBSERVATION_MAX_AGE_MS = 10 * 60_000;

type Observations = Pick<ProviderSettingsSnapshot, "accounts" | "accessSources">;
interface FleetProviderReader {
  getSnapshot(options: ProviderSnapshotReadOptions): Promise<Observations>;
}

function accountAllowance(member: PoolMember, snapshot: Observations | undefined, now: number) {
  const account = snapshot?.accounts.find(row => row.id === member.accountRef && row.providerId === member.provider);
  if (!account || account.authState !== "authenticated") return;
  const source = snapshot?.accessSources.find(row => row.id === account.accessSourceId && row.accountId === account.id
    && row.providerId === account.providerId && row.kind === "provider_account");
  if (!source || (source.fundingKind !== "owner_account" && source.fundingKind !== "owner_subscription")) return;
  if ([source.readiness.staleAfter, source.localObservation?.staleAfter].some(deadline => deadline && Date.parse(deadline) <= now)) return;
  const usage = source.usage;
  if (usage.kind !== "subscription_allowance" || usage.state !== "current" || Date.parse(usage.asOf) > now) return;
  return usage;
}

function fleetAccount(member: PoolMember, snapshot: Observations | undefined, now: Date): FleetAccount {
  const usage = accountAllowance(member, snapshot, +now);
  const windows = usage?.windows?.filter(window => !window.resetsAt || Date.parse(window.resetsAt) > +now);
  const fiveHour = windows?.find(window => window.id === "five_hour");
  const weekly = windows?.find(window => window.id === "seven_day");
  const peak = Math.max(fiveHour?.usedBasisPoints ?? 0, weekly?.usedBasisPoints ?? 0);
  const limit = member.observedLimit;
  const limited = limit && (!limit.cooldownUntil || Date.parse(limit.cooldownUntil) > +now);
  const level = limited || peak >= 10000 ? "out" : peak >= 9500 ? "critical" : peak >= 8000 ? "warn" : "ok";
  const observedAt = limited ? limit.observedAt : usage?.asOf ?? now.toISOString();
  const stale = (!limited && !fiveHour && !weekly) || +now - Date.parse(observedAt) > FLEET_OBSERVATION_MAX_AGE_MS;
  return {
    accountId: member.id, label: member.label, harness: member.harness, level,
    fiveHourPct: fiveHour ? fiveHour.usedBasisPoints / 100 : null, weeklyPct: weekly ? weekly.usedBasisPoints / 100 : null,
    resetsAt: fiveHour?.resetsAt ?? null, weeklyResetsAt: weekly?.resetsAt ?? null,
    agentCount: null, runOutEstimate: null, observedAt, stale,
  };
}

export function bindFleetAccounts(owner: string | null | undefined, slot: string, db: Kysely<any> | null,
  provider: FleetProviderReader | undefined, enabled: () => Promise<boolean>): ReadMissionFleetAccounts {
  return async (requestedOwner, signal) => {
    if (!db || !owner || requestedOwner !== owner || slot !== "primary" || !await enabled()) return null;
    signal.throwIfAborted();
    const members = await new AccountPoolRepository(db).listMembers();
    signal.throwIfAborted();
    let snapshot: Observations | undefined;
    if (provider && members.some(member => member.kind !== "matrix_credit")) {
      try {
        snapshot = await provider.getSnapshot({ includeNativeAccountMetadata: true, includeNativeAccountUsage: true,
          backgroundNativeAccountUsage: true, suppressFundedProbes: true, signal });
      } catch (error) {
        signal.throwIfAborted();
        console.warn("[agents] Fleet allowance unavailable", error instanceof Error ? error.name : "UnknownError");
      }
    }
    signal.throwIfAborted();
    const now = new Date();
    return members.map(member => fleetAccount(member, snapshot, now));
  };
}
