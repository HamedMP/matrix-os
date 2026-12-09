import type { ProviderSettingsSnapshot } from "./provider-settings.js";

/** M12.5 Agents and providers (`3233:10782`): one row per harness, shared by Native and Web Mobile. */
export interface ProviderHarnessRow {
  /** Harness instance id. */
  id: string;
  /** Harness kind (codex, pi, …), for the logo. */
  kind?: string;
  name: string;
  account: string | null;
  status: string;
  /** The access source that pays for a run, by its display name. */
  paidThrough: string | null;
  /** Signed out, installed, and this computer can start a login. */
  canSignIn: boolean;
}

const AUTH_STATUS: Record<ProviderSettingsSnapshot["harnesses"][number]["authState"], string> = {
  authenticated: "Ready",
  authenticating: "Signing in",
  unauthenticated: "Not signed in",
  expired: "Sign-in expired",
  failed: "Sign-in failed",
  unknown: "Status unknown",
};

/** One row per harness, read only from the V3 snapshot: no auth is inferred here. */
export function harnessRowsFromSnapshot(snapshot: ProviderSettingsSnapshot): ProviderHarnessRow[] {
  const accounts = new Map(snapshot.accounts.map((account) => [account.id, account]));
  const sources = new Map(snapshot.accessSources.map((source) => [source.id, source]));
  const canStartLogin = snapshot.access.mode === "writable" && snapshot.supportedActions.includes("start_login");
  return snapshot.harnesses.map((harness) => {
    const installed = harness.installState === "installed";
    const ready = harness.authState === "authenticated";
    const status = !installed ? "Not installed" : ready && !harness.enabled ? "Off" : AUTH_STATUS[harness.authState];
    const source = harness.accessSourceId ? sources.get(harness.accessSourceId) : undefined;
    const signedOut = ["unauthenticated", "expired", "failed"].includes(harness.authState);
    return {
      id: harness.id,
      kind: harness.harness,
      name: harness.displayName,
      account: harness.selectedAccountId ? accounts.get(harness.selectedAccountId)?.displayName ?? null : null,
      status,
      // Only an installed, signed-in harness has something paying for its runs.
      paidThrough: installed && ready && source ? source.displayName : null,
      canSignIn: installed && signedOut && canStartLogin && harness.loginMethods.length > 0,
    };
  });
}

/** "ChatGPT Pro · Ready", or the status alone. */
export function providerRowDetail(row: ProviderHarnessRow): string {
  return row.account ? `${row.account} · ${row.status}` : row.status;
}
