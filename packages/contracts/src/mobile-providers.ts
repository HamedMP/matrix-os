import type { ProviderSettingsSnapshot } from "./provider-settings.js";
import { usageLines } from "./provider-usage-lines.js";

/** M12.5 Agents and providers (`3233:10782`): one row per harness, shared by Native and Web Mobile. */
export interface ProviderHarnessRow {
  /** Harness instance id. */
  id: string;
  /** Harness kind (codex, pi, …), for the logo. */
  kind?: string;
  name: string;
  account: string | null;
  status: string;
  /** The harness can run now; Settings counts these as "N ready". */
  ready: boolean;
  /** The access source that pays for a run, by its display name. */
  paidThrough: string | null;
  /** Signed out, installed, and this computer can start a login. */
  canSignIn: boolean;
}

/** What the desktop's harness status rule (`@matrix-os/ui/provider-harness-status`) says about one harness. */
export interface HarnessStatusOfRow {
  status: string;
  ready: boolean;
  paidThrough?: string | null;
  signIn?: boolean;
}

type SnapshotHarness = ProviderSettingsSnapshot["harnesses"][number];

/**
 * One row per harness. Status, readiness and what pays come from `statusOf`, the same rule the desktop Agents &
 * providers page uses, so a phone never counts readiness differently (CLAUDE.md: one runnable-route predicate).
 * Contracts sits below `@matrix-os/ui`, so each surface passes the rule in.
 */
export function harnessRowsFromSnapshot(snapshot: ProviderSettingsSnapshot, statusOf: (harness: SnapshotHarness) => HarnessStatusOfRow): ProviderHarnessRow[] {
  const accounts = new Map(snapshot.accounts.map((account) => [account.id, account]));
  const canStartLogin = snapshot.access.mode === "writable" && snapshot.supportedActions.includes("start_login");
  return snapshot.harnesses.map((harness) => {
    const installed = harness.installState === "installed";
    const rule = statusOf(harness);
    return {
      id: harness.id,
      kind: harness.harness,
      name: harness.displayName,
      account: harness.selectedAccountId ? accounts.get(harness.selectedAccountId)?.displayName ?? null : null,
      status: rule.status,
      ready: rule.ready,
      // Only a harness that can run has something paying for its runs.
      paidThrough: rule.ready ? rule.paidThrough ?? null : null,
      canSignIn: installed && Boolean(rule.signIn) && canStartLogin && harness.loginMethods.length > 0,
    };
  });
}

/** "ChatGPT Pro · Ready", or the status alone. */
export function providerRowDetail(row: ProviderHarnessRow): string {
  return row.account ? `${row.account} · ${row.status}` : row.status;
}

export interface AccountUsageRow {
  id: string;
  account: string;
  /** The harness this account serves, when one has it selected. */
  harness: string | null;
  primary: string;
  secondary: string | null;
  stale: boolean;
  /** Share used, for the meter; null when the usage has no single share. */
  usedPct: number | null;
}

/** Every account with its usage, worded exactly like the desktop Accounts page (`usageLines`). */
export function accountUsageRows(snapshot: ProviderSettingsSnapshot): AccountUsageRow[] {
  const sources = new Map(snapshot.accessSources.map((source) => [source.id, source]));
  return snapshot.accounts.map((account) => {
    const usage = sources.get(account.accessSourceId)?.usage;
    const lines = usage ? usageLines(usage) : { primary: "Usage unavailable", secondary: null, stale: false };
    const usedPct = usage?.kind === "subscription_allowance" ? Math.round(usage.usedBasisPoints / 100)
      : usage?.kind === "managed_credit" && usage.limitMicrousd > 0 ? Math.min(100, Math.round((usage.usedMicrousd / usage.limitMicrousd) * 100))
      : null;
    return {
      id: account.id,
      account: account.displayName,
      harness: snapshot.harnesses.find((harness) => harness.selectedAccountId === account.id)?.displayName ?? null,
      ...lines,
      usedPct,
    };
  });
}
