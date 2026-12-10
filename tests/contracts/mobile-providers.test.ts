import { describe, expect, it } from "vitest";

import { accountUsageRows, harnessRowsFromSnapshot, providerRowDetail } from "../../packages/contracts/src/mobile.js";
import type { ProviderSettingsSnapshot } from "../../packages/contracts/src/provider-settings.js";

const harness = (over: Record<string, unknown>) => ({
  id: "h_codex", harness: "codex", displayName: "Codex", installState: "installed", authState: "authenticated", enabled: true,
  selectedAccountId: "acc_1", accessSourceId: "src_1", loginMethods: ["browser"], ...over,
});

const snapshot = {
  accounts: [{ id: "acc_1", displayName: "ChatGPT Pro" }],
  accessSources: [{ id: "src_1", displayName: "Pro" }],
  access: { mode: "writable" },
  supportedActions: ["start_login"],
  harnesses: [
    harness({}),
    harness({ id: "h_pi", harness: "pi", displayName: "Pi", authState: "unauthenticated", selectedAccountId: null, accessSourceId: null }),
    harness({ id: "h_oc", harness: "opencode", displayName: "OpenCode", installState: "not_installed", selectedAccountId: null }),
  ],
} as unknown as ProviderSettingsSnapshot;

describe("M12.5 Agents and providers rows (Figma 3233:10782)", () => {
  // The status rule is the desktop's (@matrix-os/ui/provider-harness-status), passed in so contracts stays below ui.
  const rule = (status: Record<string, { status: string; ready: boolean; paidThrough?: string; signIn?: boolean }>) =>
    (harness: { id: string }) => status[harness.id]!;

  it("reads each harness's account, and takes status, readiness, what pays and Sign in from the shared rule", () => {
    const rows = harnessRowsFromSnapshot(snapshot, rule({
      h_codex: { status: "Ready", ready: true, paidThrough: "Pro", signIn: false },
      h_pi: { status: "Not connected", ready: false, signIn: true },
      h_oc: { status: "Not installed", ready: false, signIn: true },
    }));
    expect(rows.map((row) => [row.name, providerRowDetail(row), row.ready, row.paidThrough, row.canSignIn])).toEqual([
      ["Codex", "ChatGPT Pro · Ready", true, "Pro", false],
      ["Pi", "Not connected", false, null, true],
      // Not installed: no sign-in to offer, whatever the rule says.
      ["OpenCode", "Not installed", false, null, false],
    ]);
  });

  it("never offers Sign in when this computer cannot start a login", () => {
    const readOnly = { ...snapshot, access: { mode: "read_only" } } as unknown as ProviderSettingsSnapshot;
    const rows = harnessRowsFromSnapshot(readOnly, () => ({ status: "Not connected", ready: false, signIn: true }));
    expect(rows.map((row) => row.canSignIn)).toEqual([false, false, false]);
  });
});

describe("Accounts usage on phones (same V3 data as the desktop Accounts page)", () => {
  it("lists every account with the desktop's usage wording, used share and the harness it serves", () => {
    const usageSnapshot = {
      ...snapshot,
      accounts: [
        { id: "acc_1", displayName: "ChatGPT Pro", providerId: "openai", accessSourceId: "src_1", authState: "authenticated" },
        { id: "acc_2", displayName: "Claude Max", providerId: "anthropic", accessSourceId: "src_2", authState: "authenticated" },
      ],
      accessSources: [
        { id: "src_1", displayName: "Pro", usage: { kind: "subscription_allowance", authority: "provider_allowance", state: "current", scope: "account", usedBasisPoints: 1_800, resetsAt: "2026-12-11T09:00:00.000Z", asOf: "2026-12-09T12:00:00.000Z" } },
        { id: "src_2", displayName: "Max", usage: { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account", reason: "provider_does_not_report", asOf: null } },
      ],
    } as unknown as ProviderSettingsSnapshot;
    expect(accountUsageRows(usageSnapshot)).toEqual([
      { id: "acc_1", account: "ChatGPT Pro", harness: "Codex", primary: "82% left", secondary: "Resets Dec 11, 2026", stale: false, usedPct: 18 },
      { id: "acc_2", account: "Claude Max", harness: null, primary: "Usage unavailable", secondary: "Provider Does Not Report", stale: false, usedPct: null },
    ]);
  });
});
