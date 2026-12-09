// @vitest-environment jsdom
import React from "react";
import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { poolCandidatesFromAccounts } from "../../../packages/gateway/src/ai-accounts/pool-routes.js";
import { projectProviderSettings } from "../../../packages/gateway/src/ai-providers/provider-settings-projector.js";
import { initialProviderSettingsConfiguration } from "../../../packages/gateway/src/ai-providers/provider-settings-persistence.js";
import { AccountPoolCard } from "../../../packages/ui/src/ai-accounts/AccountPoolCard.js";
import { ProviderPoolObservations } from "../../../packages/ui/src/ai-accounts/provider-observations.js";
import { providerSettingsCanonicalFixture } from "../../gateway/provider-settings-test-support.js";

it("joins a pool member's canonical account reference to the correct Settings allowance", async () => {
  const now = new Date();
  const canonical = providerSettingsCanonicalFixture();
  const account = canonical.accounts[0]!;
  const nativeSourceId = "owner_claude_profile";
  const source = canonical.accessSources[1]!;
  canonical.accessSources.push({ ...source, id: nativeSourceId, checkedAt: now.toISOString(), staleAfter: null });
  canonical.accounts.push({ ...account, id: "native-account", accountLabel: "Work" });
  canonical.instances.push({ ...canonical.instances[1]!, id: "claude_native", driverId: "claude_code",
    accountId: "native-account", accessSourceId: nativeSourceId });
  const snapshot = await projectProviderSettings({
    canonical, config: initialProviderSettingsConfiguration(canonical), now, supportedActions: [],
    claudeNativeAccountMetadata: {
      accountLabel: "Work", authMethod: "terminal", checkedAt: now.toISOString(), staleAfter: new Date(+now + 30_000).toISOString(),
      usage: { kind: "subscription_allowance", authority: "provider_allowance", state: "current", scope: "account",
        usedBasisPoints: 3333, resetsAt: new Date(+now + 60_000).toISOString(), asOf: now.toISOString() },
    },
  });
  const candidates = poolCandidatesFromAccounts(canonical.accounts, "claude");
  const members = candidates.map((candidate, position) => ({ ...candidate, id: crypto.randomUUID(), position,
    harness: "claude" as const, enabled: true, autoSwitchTarget: candidate.kind === "matrix_credit" }));
  render(<ProviderPoolObservations snapshot={snapshot}><AccountPoolCard client={{
    get: async () => ({ harness: "claude", revision: 1, onLimit: "ask", autoContinue: false, members }),
    candidates: async () => candidates, update: vi.fn(), remove: vi.fn(),
  }} /></ProviderPoolObservations>);
  const accounts = within(await screen.findByRole("region", { name: "Accounts" }));
  expect(await accounts.findByText(/^Allowance 33% · resets in/)).toBeTruthy();
  expect(accounts.getByRole("progressbar", { name: "Work Allowance" }).getAttribute("aria-valuenow")).toBe("33");
  expect(accounts.getAllByRole("progressbar")).toHaveLength(1);
});
