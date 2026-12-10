import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { describe, expect, it } from "vitest";
import { accountRows, humanModel, poolRanks, reorder, resetsIn, routeRows } from "./model";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const readiness = { state: "ready", checkedAt: "2026-12-09T11:59:00.000Z", staleAfter: null, action: "none", safeReason: null } as const;

function snapshot(): ProviderSettingsSnapshot {
  return {
    contractVersion: 1, revision: 3, refreshedAt: "2026-12-09T12:00:00.000Z",
    access: { mode: "writable" }, supportedActions: [],
    harnessCatalog: [{ harness: "hermes", displayName: "Hermes", installState: "missing", available: true, runnable: false, setupAction: "install", safeReason: null }],
    modelProviders: [{ id: "anthropic", displayName: "Anthropic", models: [{ id: "claude-opus-5", displayName: "Opus 5", enabled: true }] }],
    accessSources: [
      { id: "src_claude_max", kind: "provider_account", fundingKind: "owner_subscription", providerId: "anthropic", accountId: "acct_max", displayName: "Your Claude account", readiness, eligibleModelIds: [],
        usage: { kind: "subscription_allowance", authority: "provider_allowance", state: "current", scope: "account", usedBasisPoints: 8200, resetsAt: "2026-12-09T13:12:00.000Z", asOf: "2026-12-09T11:59:00.000Z",
          windows: [{ id: "five_hour", label: "5h", usedBasisPoints: 8200, resetsAt: "2026-12-09T13:12:00.000Z" }, { id: "weekly", label: "week", usedBasisPoints: 4600, resetsAt: "2026-12-12T00:00:00.000Z" }] } },
      { id: "src_claude_pro", kind: "provider_account", fundingKind: "owner_subscription", providerId: "anthropic", accountId: "acct_pro", displayName: "Claude Pro", readiness, eligibleModelIds: [],
        usage: { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account", reason: "not_authenticated", asOf: null } },
    ],
    accounts: [
      { id: "acct_max", providerId: "anthropic", displayName: "Claude Max · personal", authMethod: "oauth", authState: "authenticated", lastCheckedAt: null, accessSourceId: "src_claude_max",
        dependencies: { activeChatCount: 4, resumableChatCount: 0, harnessInstanceCount: 1 }, connectionDetails: { planName: "Claude Max" } },
      { id: "acct_pro", providerId: "anthropic", displayName: "Claude Pro · work", authMethod: "oauth", authState: "expired", lastCheckedAt: null, accessSourceId: "src_claude_pro",
        dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 1 } },
    ],
    harnesses: [{
      id: "harness_claude", harness: "claude", displayName: "Claude", accentColor: null, enabled: true, version: "2.1.0", installState: "installed", authState: "authenticated",
      loginMethods: ["oauth"], recommendedLoginMethod: "oauth", connectivity: "online", accountIds: ["acct_max", "acct_pro"], selectedAccountId: "acct_max",
      accessSourceId: "src_claude_max", route: { kind: "fixed", providerId: "anthropic", modelId: "claude-opus-5" }, activeChatCount: 4,
    }],
  } as unknown as ProviderSettingsSnapshot;
}

describe("settings provider model", () => {
  it("3g.1: a harness row names who pays, the model and a Ready state; missing catalog harnesses read Not set up", () => {
    const rows = routeRows(snapshot());
    expect(rows[0]).toMatchObject({ harness: "claude", paidThrough: "Your Claude account · Max", model: "Opus 5", status: { label: "Ready", tone: "done" } });
    expect(rows[1]).toMatchObject({ harness: "hermes", instanceId: null, status: { label: "Not set up" } });
  });

  it("a read-only computer never claims Ready for an unknown harness", () => {
    const data = snapshot();
    data.access = { mode: "read_only", reason: "runtime_unavailable" };
    data.harnesses[0] = { ...data.harnesses[0]!, enabled: false, installState: "unknown", authState: "unknown", connectivity: "offline", accessSourceId: null, selectedAccountId: null, version: null };
    expect(routeRows(data)[0]!.status).toEqual({ label: "Offline", tone: "neutral" });
  });

  it("5.5: every account lists its usage windows, warns near the limit and shows the reset time there", () => {
    const [max, pro] = accountRows(snapshot(), NOW);
    expect(max).toMatchObject({ name: "Claude Max · personal", source: "Claude Code · subscription", status: { label: "In use · 4 agents", tone: "info" } });
    expect(max!.windows.map((window) => [window.caption, window.tone])).toEqual([["5h 82% · resets 1h 12m", "warn"], ["week 46%", "ok"]]);
    // A signed-out account shows no stale usage and asks to sign in.
    expect(pro).toMatchObject({ signedIn: false, windows: [], status: { label: "Sign in", tone: "needs-you" } });
  });

  it("34.11: fallback ranks follow enabled pool members in order", () => {
    const ranks = poolRanks({ harness: "claude", onLimit: "ask", autoContinue: false, revision: 2, members: [
      { id: "6f1c1d1e-0000-4000-8000-000000000002", harness: "claude", accountRef: "b", label: "B", provider: "anthropic", kind: "api_key", position: 1, enabled: true, autoSwitchTarget: true },
      { id: "6f1c1d1e-0000-4000-8000-000000000001", harness: "claude", accountRef: "a", label: "A", provider: "anthropic", kind: "team_seat", position: 0, enabled: true, autoSwitchTarget: true },
      { id: "6f1c1d1e-0000-4000-8000-000000000003", harness: "claude", accountRef: "c", label: "C", provider: "anthropic", kind: "api_key", position: 2, enabled: false, autoSwitchTarget: true },
    ] });
    expect(ranks).toEqual({ a: 1, b: 2 });
  });

  it("names models the catalog doesn't list yet", () => {
    expect(humanModel("claude-fable-5")).toBe("Fable 5");
    expect(humanModel("opencode:big-pickle")).toBe("Big Pickle");
    expect(humanModel("@cf/deepseek-ai/deepseek-v4.1-flash-1017")).toBe("Deepseek V4.1 Flash");
    expect(humanModel("gpt-5.5")).toBe("GPT-5.5");
  });

  it("reorder and reset helpers", () => {
    expect(reorder(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(reorder(["a", "b"], 1, 5)).toEqual(["a", "b"]);
    expect(resetsIn("2026-12-09T11:00:00.000Z", NOW)).toBeNull();
    expect(resetsIn("2026-12-11T14:00:00.000Z", NOW)).toBe("resets in 2d 2h");
  });
});

// 3g.1 "Turn on": a switched-off harness with a working route, or Pi/OpenCode with Matrix AI ready, turns on in one click; Claude never borrows the keyless route.
describe("turn on", () => {
  it("re-enables a switched-off harness whose route is ready", () => {
    const data = snapshot();
    data.harnesses[0] = { ...data.harnesses[0]!, enabled: false, configuredEnabled: false } as typeof data.harnesses[number];
    expect(routeRows(data)[0]!.turnOn).toEqual({ type: "set_harness_enabled", harnessInstanceId: "harness_claude", enabled: true });
  });

  it("offers Matrix AI to Pi but not to Claude", () => {
    const data = snapshot();
    data.accessSources.push({ id: "src_matrix", kind: "matrix_gateway", fundingKind: "matrix_credit", providerId: "matrix", accountId: null, displayName: "Matrix AI", readiness, eligibleModelIds: [], usage: { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account", reason: "not_authenticated", asOf: null } } as unknown as typeof data.accessSources[number]);
    const pi = { ...data.harnesses[0]!, id: "harness_pi", harness: "pi", displayName: "Pi", enabled: false, accessSourceId: null, selectedAccountId: null } as unknown as typeof data.harnesses[number];
    data.harnesses.push(pi);
    data.harnesses[0] = { ...data.harnesses[0]!, enabled: false, accessSourceId: null, selectedAccountId: null } as typeof data.harnesses[number];
    const rows = routeRows(data);
    expect(rows.find((row) => row.harness === "pi")!.turnOn).toEqual({ type: "select_access_source", harnessInstanceId: "harness_pi", accessSourceId: "src_matrix", enableHarness: true });
    expect(rows.find((row) => row.harness === "claude")!.turnOn).toBeUndefined();
  });

  it("OpenCode's free route (no sign-in needed) reads Ready when on, and Turn on when off, never 'Set up'", () => {
    const data = snapshot();
    data.accessSources.push({ id: "harness_opencode_opencode", kind: "harness_profile", fundingKind: "harness_owned", providerId: null, accountId: null, displayName: "OpenCode account",
      readiness: { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" }, eligibleModelIds: [], usage: { kind: "unavailable", authority: "unavailable", state: "unavailable", scope: "account", reason: "not_authenticated", asOf: null } } as unknown as typeof data.accessSources[number]);
    const opencode = { ...data.harnesses[0]!, id: "harness_opencode", harness: "opencode", displayName: "OpenCode", authState: "unknown", accessSourceId: "harness_opencode_opencode", selectedAccountId: null } as unknown as typeof data.harnesses[number];
    data.harnesses.push(opencode);
    const free = new Set(["harness_opencode_opencode"]);
    const on = routeRows(data, free).find((row) => row.harness === "opencode")!;
    expect(on).toMatchObject({ paidThrough: "Free · no sign-in needed", status: { label: "Ready", tone: "done" } });
    expect(on.turnOn).toBeUndefined();
    data.harnesses[1] = { ...opencode, enabled: false } as typeof data.harnesses[number];
    expect(routeRows(data, free).find((row) => row.harness === "opencode")!.turnOn).toEqual({ type: "set_harness_enabled", harnessInstanceId: "harness_opencode", enabled: true });
    expect(routeRows(data, new Set()).find((row) => row.harness === "opencode")!.paidThrough).toBe("OpenCode account");
  });

  it("never offers it on a read-only computer", () => {
    const data = snapshot();
    data.access = { mode: "read_only", reason: "runtime_unavailable" } as typeof data.access;
    data.harnesses[0] = { ...data.harnesses[0]!, enabled: false, configuredEnabled: false } as typeof data.harnesses[number];
    expect(routeRows(data)[0]!.turnOn).toBeUndefined();
  });
});
