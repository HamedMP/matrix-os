import { expect, it } from "vitest";
import { providerPoolObservations } from "../../../packages/ui/src/ai-accounts/provider-observations.js";
import type { ProviderAccessSource, ProviderAccount } from "@matrix-os/contracts";
import { snapshot } from "../provider-managed-credit-fixture";

it("attributes a current allowance only to its exact authenticated account and stops at reset", () => {
  const data = snapshot();
  const now = Date.parse("2026-12-09T12:00:00Z");
  const resetsAt = new Date(now + 60000).toISOString();
  const source: ProviderAccessSource = { ...data.accessSources[0]!, id: "codex-profile", kind: "provider_account",
    providerId: "openai", fundingKind: "owner_account", accountId: "personal", usage: { kind: "subscription_allowance",
      authority: "provider_allowance", state: "current", scope: "account", usedBasisPoints: 6100,
      asOf: new Date(now).toISOString(), resetsAt } };
  const account: ProviderAccount = { id: "personal", authState: "authenticated", authMethod: "terminal",
    displayName: "Personal", providerId: "openai", accessSourceId: source.id, lastCheckedAt: null,
    dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 } };
  data.accounts = [account, { ...account, id: "work" }];
  data.accessSources = [source];
  const result = providerPoolObservations(data, now);
  expect(result.personal?.windows).toEqual([{ label: "Allowance", percent: 61, detail: "61% used", resetsAt }]);
  expect(result.personal?.inUseBy).toBeUndefined();
  expect(result.work).toBeUndefined();
  expect(providerPoolObservations(data, Date.parse(resetsAt))).toEqual({});
  expect(providerPoolObservations(data, now - 1)).toEqual({});
  source.readiness = { ...source.readiness, staleAfter: new Date(now).toISOString() };
  expect(providerPoolObservations(data, now)).toEqual({});
  source.readiness.staleAfter = null;
  account.authState = "expired";
  expect(providerPoolObservations(data, now)).toEqual({});
});
