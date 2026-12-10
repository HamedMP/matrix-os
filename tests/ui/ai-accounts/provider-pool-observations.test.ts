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

// Collector windows (WS-15 e9b331f041): each window becomes a bar with its own reset; a window that has reset
// drops out instead of showing a stale percentage. Fault: only one "Allowance" bar for Claude 5h + weekly.
it("maps every current allowance window to its own bar and drops a window once it resets", () => {
  const data = snapshot();
  const now = Date.parse("2026-12-09T12:00:00Z");
  const soon = new Date(now + 60_000).toISOString();
  const week = new Date(now + 3 * 86_400_000).toISOString();
  const source: ProviderAccessSource = { ...data.accessSources[0]!, id: "claude-profile", kind: "provider_account",
    providerId: "anthropic", fundingKind: "owner_subscription", accountId: "max", usage: { kind: "subscription_allowance",
      authority: "provider_allowance", state: "current", scope: "account", usedBasisPoints: 8200,
      asOf: new Date(now).toISOString(), resetsAt: week, windows: [
        { id: "five_hour", label: "5h", usedBasisPoints: 8200, resetsAt: soon },
        { id: "seven_day", label: "Week", usedBasisPoints: 4600, resetsAt: week },
      ] } };
  data.accounts = [{ id: "max", authState: "authenticated", authMethod: "terminal", displayName: "Max", providerId: "anthropic",
    accessSourceId: source.id, lastCheckedAt: null, dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 } }];
  data.accessSources = [source];
  expect(providerPoolObservations(data, now).max?.windows).toEqual([
    { label: "5h", percent: 82, detail: "82% used", resetsAt: soon },
    { label: "Week", percent: 46, detail: "46% used", resetsAt: week },
  ]);
  expect(providerPoolObservations(data, now + 60_000).max?.windows).toEqual([
    { label: "Week", percent: 46, detail: "46% used", resetsAt: week },
  ]);
});

// WS-15 edge: the summary resetsAt is the primary (5h) window. Once it passes, a still-current weekly window must
// keep the account visible. Fault: the whole account vanished at the 5h reset.
it("keeps a current weekly window after the primary five-hour reset passes", () => {
  const data = snapshot();
  const now = Date.parse("2026-12-09T12:00:00Z");
  const soon = new Date(now + 60_000).toISOString();
  const week = new Date(now + 3 * 86_400_000).toISOString();
  const source: ProviderAccessSource = { ...data.accessSources[0]!, id: "claude-profile", kind: "provider_account",
    providerId: "anthropic", fundingKind: "owner_subscription", accountId: "max", usage: { kind: "subscription_allowance",
      authority: "provider_allowance", state: "current", scope: "account", usedBasisPoints: 8200,
      asOf: new Date(now).toISOString(), resetsAt: soon, windows: [
        { id: "five_hour", label: "5h", usedBasisPoints: 8200, resetsAt: soon },
        { id: "seven_day", label: "Week", usedBasisPoints: 4600, resetsAt: week },
      ] } };
  data.accounts = [{ id: "max", authState: "authenticated", authMethod: "terminal", displayName: "Max", providerId: "anthropic",
    accessSourceId: source.id, lastCheckedAt: null, dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 } }];
  data.accessSources = [source];
  expect(providerPoolObservations(data, now + 60_000).max?.windows).toEqual([
    { label: "Week", percent: 46, detail: "46% used", resetsAt: week },
  ]);
  const { windows: _windows, ...legacy } = source.usage as typeof source.usage & { windows?: unknown };
  source.usage = legacy as typeof source.usage;
  expect(providerPoolObservations(data, now + 60_000).max).toBeUndefined();
});

// 34.11 Matrix AI credit "$12 today" (WS-15 producer: managed_credit usage.spentTodayMicrousd, UTC date of asOf).
// The pool's matrix-ai-credit row shows today's spend, including a real zero; yesterday's, stale or missing readings
// show nothing. Fault: a stale or yesterday total presented as today.
it("binds today's Matrix AI credit spend to the matrix-ai-credit row, and only today's", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const withSpend = (spentTodayMicrousd: number | undefined, asOf: string, state: "current" | "stale" = "current") => {
    const data = snapshot();
    data.accessSources[0]!.usage = { ...data.accessSources[0]!.usage, state, asOf,
      ...(spentTodayMicrousd === undefined ? {} : { spentTodayMicrousd }) } as typeof data.accessSources[0]["usage"];
    return providerPoolObservations(data, now)["matrix-ai-credit"]?.fallbackDetail;
  };
  expect(withSpend(12_000_000, "2026-12-09T11:59:00Z")).toBe("$12.00 today");
  expect(withSpend(0, "2026-12-09T00:00:05Z")).toBe("$0.00 today");
  expect(withSpend(12_000_000, "2026-12-08T23:59:00Z")).toBeUndefined();
  expect(withSpend(12_000_000, "2026-12-09T11:59:00Z", "stale")).toBeUndefined();
  expect(withSpend(undefined, "2026-12-09T11:59:00Z")).toBeUndefined();
});
