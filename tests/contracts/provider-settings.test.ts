import { describe, expect, it } from "vitest";
import {
  ProviderAccountSchema,
  ProviderConnectionAttemptActionSchema,
  ProviderConnectionAttemptSchema,
  ProviderSettingsMutationResponseSchema,
  ProviderSettingsMutationSchema,
  ProviderSettingsSnapshotSchema,
  ProviderSettingsSupportedActionSchema,
  ProviderUsageSchema,
  isAntigravityNativeRoute,
  isNativeGenericHarnessCredentialRoute,
  isPortableGenericHarnessCredentialRoute,
  isRunnableGenericHarnessCredentialRoute,
  isSupportedGenericHarnessCredentialRoute,
  type ProviderSettingsMutation,
  type ProviderSettingsSnapshot,
} from "@matrix-os/contracts";

const now = "2026-08-30T10:00:00.000Z";
const later = "2026-09-30T10:00:00.000Z";

describe("source-aware Chat credit", () => {
  function usage() {
    const value = makeSnapshot().accessSources[0]!.usage;
    if (value.kind !== "managed_credit") throw new Error("Managed fixture required");
    return { ...value, chatAvailability: { contractVersion: 1, asOf: now,
      eligibleBalanceMicrousd: 500_000, availableBalanceMicrousd: 250_000 } };
  }
  it("adds an independent projection without changing legacy arithmetic", () => {
    expect(ProviderUsageSchema.parse(usage())).toMatchObject({ remainingMicrousd: 750_000,
      chatAvailability: { availableBalanceMicrousd: 250_000 } });
    expect(ProviderUsageSchema.safeParse(makeSnapshot().accessSources[0]!.usage).success).toBe(true);
  });
  it.each([
    { asOf: later }, { eligibleBalanceMicrousd: 1_000_001 },
    { availableBalanceMicrousd: 750_001, eligibleBalanceMicrousd: 800_000 },
    { availableBalanceMicrousd: 500_001 }, { availableBalanceMicrousd: -1 },
    { availableBalanceMicrousd: 0.5 }, { contractVersion: 2 },
  ])("rejects inconsistent Chat funding: %j", patch => {
    const value = usage(); Object.assign(value.chatAvailability, patch);
    expect(ProviderUsageSchema.safeParse(value).success).toBe(false);
  });
});

describe("Matrix AI upstream preference", () => {
  it("exposes a bounded shared preference only when platform truth supplies it", () => {
    const value = makeSnapshot();
    value.upstreamPreference = {
      selectedUpstream: "aws_bedrock",
      effectiveUpstream: "cloudflare",
      revision: 3,
      updatedAt: now,
      validThrough: later,
    };
    value.supportedActions.push("set_gateway_upstream");
    expect(ProviderSettingsSnapshotSchema.parse(value).upstreamPreference).toEqual(value.upstreamPreference);
    expect(ProviderSettingsMutationSchema.parse({
      type: "set_gateway_upstream",
      expectedRevision: value.revision,
      expectedUpstreamRevision: 3,
      idempotencyKey: "upstream_1",
      selectedUpstream: "cloudflare",
    })).toMatchObject({ type: "set_gateway_upstream", selectedUpstream: "cloudflare" });
  });

  it("rejects discovery/action inconsistencies and unknown upstreams", () => {
    const value = makeSnapshot();
    value.supportedActions.push("set_gateway_upstream");
    expect(ProviderSettingsSnapshotSchema.safeParse(value).success).toBe(false);
    expect(ProviderSettingsMutationSchema.safeParse({
      type: "set_gateway_upstream",
      expectedRevision: 0,
      expectedUpstreamRevision: 0,
      idempotencyKey: "upstream_2",
      selectedUpstream: "provider_from_header",
    }).success).toBe(false);
  });
});

function readiness(state: "ready" | "stale" = "ready") {
  return {
    state,
    checkedAt: now,
    staleAfter: later,
    action: state === "ready" ? "none" as const : "retry" as const,
    safeReason: state === "ready" ? null : "timeout" as const,
  };
}

function makeSnapshot(): ProviderSettingsSnapshot {
  return {
    contractVersion: 1,
    projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 12 },
    revision: 12,
    refreshedAt: now,
    access: { mode: "writable" },
    supportedActions: [
      "add_harness",
      "remove_harness",
      "update_harness",
      "set_harness_enabled",
      "set_route",
      "select_account",
      "select_access_source",
      "set_gateway_budget",
      "set_gateway_allowlist",
    ],
    harnessCatalog: [
      {
        harness: "hermes",
        displayName: "Hermes",
        installState: "installed",
        available: true,
        runnable: true,
        setupAction: "none",
        safeReason: null,
      },
      {
        harness: "openclaw",
        displayName: "OpenClaw",
        installState: "missing",
        available: true,
        runnable: false,
        setupAction: "install",
        safeReason: "not_installed",
      },
      {
        harness: "pi",
        displayName: "Pi",
        installState: "missing",
        available: false,
        runnable: false,
        setupAction: "none",
        safeReason: "runtime_not_supported",
      },
      {
        harness: "opencode",
        displayName: "OpenCode",
        installState: "unknown",
        available: false,
        runnable: false,
        setupAction: "none",
        safeReason: "runtime_not_supported",
      },
    ],
    modelProviders: [{
      id: "anthropic",
      displayName: "Anthropic",
      models: [{ id: "anthropic/claude-opus-5", displayName: "Claude Opus 5", enabled: true }],
    }],
    accessSources: [
      {
        id: "source_matrix",
        kind: "matrix_gateway",
        fundingKind: "matrix_included",
        providerId: "anthropic",
        accountId: null,
        displayName: "Matrix AI included credit",
        readiness: readiness(),
        eligibleModelIds: ["anthropic/claude-opus-5"],
        usage: {
          kind: "managed_credit",
          authority: "matrix_ledger",
          state: "current",
          scope: "owner_entitlement",
          currency: "USD",
          usedMicrousd: 200_000,
          remainingMicrousd: 750_000,
          limitMicrousd: 1_000_000,
          periodStartedAt: now,
          resetsAt: later,
          asOf: now,
          credit: {
            promotionalBalanceMicrousd: 500_000,
            addonBalanceMicrousd: 500_000,
            creditBalanceMicrousd: 1_000_000,
            reservedMicrousd: 250_000,
            remainingBalanceMicrousd: 750_000,
          },
          budget: {
            monthlyBudgetMicrousd: 1_000_000,
            settledThisMonthMicrousd: 200_000,
            reservedThisMonthMicrousd: 50_000,
            remainingBudgetMicrousd: 750_000,
          },
        },
      },
      {
        id: "source_personal",
        kind: "provider_account",
        fundingKind: "owner_subscription",
        providerId: "anthropic",
        accountId: "account_personal",
        displayName: "Personal Anthropic subscription",
        readiness: readiness(),
        eligibleModelIds: ["anthropic/claude-opus-5"],
        usage: {
          kind: "subscription_allowance",
          authority: "provider_allowance",
          state: "current",
          scope: "account",
          usedBasisPoints: 2_500,
          resetsAt: later,
          asOf: now,
        },
      },
    ],
    accounts: [{
      id: "account_personal",
      providerId: "anthropic",
      displayName: "Personal",
      authMethod: "terminal",
      authState: "authenticated",
      lastCheckedAt: now,
      accessSourceId: "source_personal",
      dependencies: { activeChatCount: 2, resumableChatCount: 1, harnessInstanceCount: 1 },
    }],
    harnesses: [{
      id: "harness_hermes",
      harness: "hermes",
      displayName: "Hermes",
      accentColor: "teal",
      enabled: true,
      version: "1.8.0",
      installState: "installed",
      authState: "authenticated",
      loginMethods: ["terminal"],
      recommendedLoginMethod: "terminal",
      connectivity: "online",
      accountIds: ["account_personal"],
      selectedAccountId: null,
      accessSourceId: "source_matrix",
      route: {
        kind: "configurable",
        providerId: "anthropic",
        modelId: "anthropic/claude-opus-5",
      },
      activeChatCount: 2,
    }],
    gatewayPolicy: {
      accessSourceId: "source_matrix",
      monthlyBudgetMicrousd: 1_000_000,
      allowedModelIds: ["anthropic/claude-opus-5"],
      topUpEnabled: true,
    },
  };
}

const mutationBase = { expectedRevision: 12, idempotencyKey: "mutation_123" } as const;
const dependencyGuard = {
  activeChatCount: 2,
  resumableChatCount: 1,
  harnessInstanceCount: 1,
} as const;

describe("provider settings contracts", () => {
  it("identifies only Anthropic API-key and Matrix-gateway routes as portable to generic coding harnesses", () => {
    const snapshot = makeSnapshot();
    const harness = { ...snapshot.harnesses[0]!, harness: "pi" as const };
    const gateway = { ...snapshot.accessSources[0]!, id: "matrix_included" };
    const subscription = snapshot.accessSources[1]!;
    const apiKey = {
      ...subscription,
      id: "owner_anthropic_key",
      fundingKind: "owner_api_key" as const,
    };

    expect(isPortableGenericHarnessCredentialRoute(
      { ...harness, accessSourceId: gateway.id },
      gateway,
    )).toBe(true);
    expect(isPortableGenericHarnessCredentialRoute(
      { ...harness, harness: "opencode", accessSourceId: apiKey.id },
      apiKey,
    )).toBe(true);
    expect(isPortableGenericHarnessCredentialRoute(
      { ...harness, accessSourceId: subscription.id },
      subscription,
    )).toBe(false);
    expect(isPortableGenericHarnessCredentialRoute(
      { ...harness, route: { ...harness.route, providerId: "openai" } },
      gateway,
    )).toBe(false);
    expect(isPortableGenericHarnessCredentialRoute(
      { ...harness, harness: "claude" },
      gateway,
    )).toBe(false);
    expect(isPortableGenericHarnessCredentialRoute(
      { ...harness, accessSourceId: "source_other" },
      gateway,
    )).toBe(false);
  });

  it("accepts only the owning Pi/OpenCode runtime as a native harness credential route", () => {
    const snapshot = makeSnapshot();
    const harness = {
      ...snapshot.harnesses[0]!,
      harness: "opencode" as const,
      route: { kind: "configurable" as const, providerId: "baseten", modelId: "baseten:zai-org/GLM-5.3" },
      accessSourceId: "harness_opencode_baseten",
      selectedAccountId: null,
    };
    const source = {
      ...snapshot.accessSources[0]!,
      id: "harness_opencode_baseten",
      kind: "harness_profile" as const,
      harness: "opencode" as const,
      fundingKind: "owner_account" as const,
      providerId: "baseten",
      accountId: null,
      eligibleModelIds: ["baseten:zai-org/GLM-5.3"],
    };

    expect(isNativeGenericHarnessCredentialRoute(harness, source)).toBe(true);
    expect(isRunnableGenericHarnessCredentialRoute(harness, source)).toBe(true);
    expect(isNativeGenericHarnessCredentialRoute(
      { ...harness, harness: "pi" },
      source,
    )).toBe(false);
  });

  it.each([
    ["hermes", "pi"], ["hermes", "opencode"],
    ["openclaw", "pi"], ["openclaw", "opencode"],
  ] as const)("rejects a %s route using a foreign %s native profile", (harnessKind, nativeOwner) => {
    const snapshot = makeSnapshot();
    const source = {
      ...snapshot.accessSources[1]!,
      id: `harness_${nativeOwner}_openai-codex`,
      kind: "harness_profile" as const,
      harness: nativeOwner,
      fundingKind: "owner_account" as const,
      providerId: "openai-codex",
      accountId: null,
      eligibleModelIds: ["openai-codex:gpt-5.6-sol"],
    };
    const harness = {
      ...snapshot.harnesses[0]!, harness: harnessKind, accessSourceId: source.id,
      route: { kind: "configurable" as const, providerId: source.providerId, modelId: source.eligibleModelIds[0]! },
    };

    expect(isSupportedGenericHarnessCredentialRoute(harness, source)).toBe(false);
  });

  it.each(["hermes", "openclaw"] as const)("preserves provider accounts and excludes Matrix relay for %s", (harnessKind) => {
    const snapshot = makeSnapshot();
    const harness = { ...snapshot.harnesses[0]!, harness: harnessKind };

    expect(isSupportedGenericHarnessCredentialRoute(harness, snapshot.accessSources[1])).toBe(true);
    expect(isSupportedGenericHarnessCredentialRoute(harness, {
      ...snapshot.accessSources[1]!, fundingKind: "owner_api_key",
    })).toBe(true);
    expect(isSupportedGenericHarnessCredentialRoute(harness, snapshot.accessSources[0])).toBe(false);
  });

  it.each(["hermes", "openclaw"] as const)("requires an access source for %s", (harnessKind) => {
    const harness = { ...makeSnapshot().harnesses[0]!, harness: harnessKind };

    expect(isSupportedGenericHarnessCredentialRoute(harness, null)).toBe(false);
    expect(isSupportedGenericHarnessCredentialRoute(harness, undefined)).toBe(false);
  });

  it("accepts a secret-free UI mutation projection derived from V3", () => {
    expect(ProviderSettingsSnapshotSchema.parse(makeSnapshot())).toEqual(makeSnapshot());
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...makeSnapshot(),
      projectionOf: { contract: "different-contract", contractVersion: 3, revision: 12 },
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...makeSnapshot(),
      projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 11 },
    }).success).toBe(true);
    const unavailableLogin = makeSnapshot();
    unavailableLogin.harnesses[0]!.loginMethods = [];
    unavailableLogin.harnesses[0]!.recommendedLoginMethod = null;
    expect(ProviderSettingsSnapshotSchema.safeParse(unavailableLogin).success).toBe(true);
    unavailableLogin.harnesses[0]!.recommendedLoginMethod = "terminal";
    expect(ProviderSettingsSnapshotSchema.safeParse(unavailableLogin).success).toBe(false);
  });

  it("requires a truthful, unique four-harness setup catalog", () => {
    const snapshot = makeSnapshot();
    expect(snapshot.harnessCatalog.map((entry) => entry.harness)).toEqual([
      "hermes", "openclaw", "pi", "opencode",
    ]);

    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      harnessCatalog: snapshot.harnessCatalog.slice(0, 3),
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      harnessCatalog: snapshot.harnessCatalog.map((entry) => entry.harness === "openclaw"
        ? { ...entry, runnable: true }
        : entry),
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      harnessCatalog: snapshot.harnessCatalog.map((entry) => entry.harness === "pi"
        ? { ...entry, setupAction: "install" }
        : entry),
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      configurationHarnessKinds: ["hermes"],
    }).success).toBe(false);
  });

  it("validates offered Matrix inventory references without requiring runnable readiness", () => {
    const snapshot = makeSnapshot();
    snapshot.accessSources[0]!.readiness = { ...readiness(), state: "unavailable", action: "retry", safeReason: "provider_unavailable" };
    snapshot.accessSources[0]!.eligibleModelIds = [];
    snapshot.gatewayPolicy!.allowedModelIds = [];
    snapshot.harnesses[0]!.accessSourceId = "source_personal";
    snapshot.harnesses[0]!.selectedAccountId = "account_personal";
    const model = { ...snapshot.modelProviders[0]!.models[0]!, providerId: "anthropic" as const, accessSourceId: "source_matrix" };
    expect(ProviderSettingsSnapshotSchema.safeParse({ ...snapshot, matrixModelInventory: [model] })).toEqual(expect.objectContaining({ success: true }));
    for (const invalid of [
      { ...model, accessSourceId: "missing_source" },
      { ...model, accessSourceId: "source_personal" },
      { ...model, providerId: "openai" },
      { ...model, id: "missing_model" },
    ]) {
      expect(ProviderSettingsSnapshotSchema.safeParse({ ...snapshot, matrixModelInventory: [invalid] }).success).toBe(false);
    }
  });

  it("keeps accounts owner-funded, opaque, reciprocal, and secret-free", () => {
    const account = makeSnapshot().accounts[0]!;
    expect(ProviderAccountSchema.parse(account).id).toBe("account_personal");
    expect(ProviderAccountSchema.safeParse({ ...account, authMethod: "managed" }).success).toBe(false);
    expect(ProviderAccountSchema.safeParse({ ...account, apiKey: "sk-secret" }).success).toBe(false);
    expect(ProviderAccountSchema.safeParse({ ...account, displayName: "token=secret-value" }).success).toBe(false);

    const snapshot = makeSnapshot();
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      accounts: [{ ...account, accessSourceId: "source_matrix" }],
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      accessSources: snapshot.accessSources.map((source) =>
        source.id === "source_personal" ? { ...source, accountId: "account_other" } : source),
    }).success).toBe(false);
  });

  it("uses microusd and reconciles exact managed credit", () => {
    const usage = makeSnapshot().accessSources[0]!.usage;
    expect(ProviderUsageSchema.parse(usage).kind).toBe("managed_credit");
    expect(ProviderUsageSchema.safeParse({ ...usage, remainingMicrousd: 750_001 }).success).toBe(false);
    if (usage.kind !== "managed_credit") throw new Error("Expected managed credit fixture");
    expect(ProviderUsageSchema.safeParse({
      ...usage,
      credit: { ...usage.credit, addonBalanceMicrousd: 400_000 },
    }).success).toBe(false);
    expect(ProviderUsageSchema.safeParse({
      ...usage,
      budget: { ...usage.budget, remainingBudgetMicrousd: 700_000 },
    }).success).toBe(false);
    expect(ProviderUsageSchema.safeParse({ ...usage, remainingCents: 75 }).success).toBe(false);
  });

  it("represents authoritative, fresh metered and subscription usage", () => {
    expect(ProviderUsageSchema.safeParse({
      kind: "metered_api",
      authority: "matrix_observed",
      state: "stale",
      scope: "account",
      currency: "USD",
      observedUsageMicrousd: 425_000,
      providerBalance: {
        authority: "provider_balance",
        state: "current",
        remainingMicrousd: 900_000,
        asOf: now,
      },
      periodStartedAt: now,
      resetsAt: null,
      asOf: now,
    }).success).toBe(true);
    expect(ProviderUsageSchema.safeParse({
      kind: "subscription_allowance",
      authority: "provider_allowance",
      state: "current",
      scope: "account",
      usedBasisPoints: 7_500,
      resetsAt: later,
      asOf: now,
    }).success).toBe(true);
  });

  it("allows gateway usage to remain unavailable until the Matrix ledger exists", () => {
    const snapshot = makeSnapshot();
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      accessSources: snapshot.accessSources.map((source) => source.id === "source_matrix" ? {
        ...source,
        readiness: readiness("stale"),
        usage: {
          kind: "unavailable",
          authority: "unavailable",
          state: "unavailable",
          scope: "owner_entitlement",
          reason: "ledger_not_available",
          asOf: null,
        },
      } : source),
    }).success).toBe(true);
  });

  it("distinguishes included and add-on Matrix funding", () => {
    const snapshot = makeSnapshot();
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      accessSources: snapshot.accessSources.map((source) =>
        source.id === "source_matrix" ? { ...source, fundingKind: "matrix_addon" } : source),
    }).success).toBe(true);
  });

  it("rejects incoherent harness account and access-source selections", () => {
    const snapshot = makeSnapshot();
    const harness = snapshot.harnesses[0]!;
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      harnesses: [{ ...harness, selectedAccountId: "account_personal" }],
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      harnesses: [{ ...harness, accessSourceId: "source_personal", selectedAccountId: null }],
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      harnesses: [{ ...harness, accessSourceId: "source_personal", selectedAccountId: "account_personal" }],
    }).success).toBe(true);
  });

  it("rejects disabled and gateway-disallowed route models", () => {
    const snapshot = makeSnapshot();
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      modelProviders: snapshot.modelProviders.map((provider) => ({
        ...provider,
        models: provider.models.map((model) => ({ ...model, enabled: false })),
      })),
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      gatewayPolicy: { ...snapshot.gatewayPolicy!, allowedModelIds: [] },
    }).success).toBe(false);
  });

  it("retains an explicitly unavailable saved route outside the selectable catalog", () => {
    const snapshot = makeSnapshot();
    const unavailableHarness = {
      ...snapshot.harnesses[0]!,
      connectivity: "offline",
      authState: "failed",
      enabled: false,
      accessSourceId: null,
      selectedAccountId: null,
      routeAvailability: "catalog_unavailable",
      route: { kind: "configurable", providerId: "baseten", modelId: "baseten:zai-org/GLM-5.3" },
    };

    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      harnesses: [unavailableHarness],
    }).success).toBe(true);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      harnesses: [{ ...unavailableHarness, routeAvailability: undefined }],
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      harnesses: [{ ...unavailableHarness, accessSourceId: "source_personal" }],
    }).success).toBe(false);
  });

  it("represents fixed routes but only permits model mutations on configurable routes", () => {
    const snapshot = makeSnapshot();
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      harnesses: [{
        ...snapshot.harnesses[0]!,
        harness: "claude",
        route: { ...snapshot.harnesses[0]!.route, kind: "fixed" },
      }],
    }).success).toBe(true);
    expect(ProviderSettingsMutationSchema.safeParse({
      type: "set_route",
      ...mutationBase,
      harnessInstanceId: "harness_hermes",
      route: { kind: "fixed", providerId: "anthropic", modelId: "anthropic/claude-opus-5" },
      accessSourceId: "source_personal",
      accountId: "account_personal",
    }).success).toBe(false);
  });

  it("requires route, access source, and account to change atomically", () => {
    expect(ProviderSettingsMutationSchema.safeParse({
      type: "set_route",
      ...mutationBase,
      harnessInstanceId: "harness_hermes",
      route: { kind: "configurable", providerId: "openai", modelId: "openai/gpt-5.6" },
    }).success).toBe(false);
    expect(ProviderSettingsMutationSchema.safeParse({
      type: "set_route",
      ...mutationBase,
      harnessInstanceId: "harness_hermes",
      route: { kind: "configurable", providerId: "openai", modelId: "openai/gpt-5.6" },
      accessSourceId: "source_openai",
      accountId: "account_openai",
    }).success).toBe(true);
  });

  it.each(["missing", "installing", "failed", "unknown"] as const)(
    "accepts the %s install state",
    (installState) => {
      const snapshot = makeSnapshot();
      expect(ProviderSettingsSnapshotSchema.safeParse({
        ...snapshot,
        harnesses: [{
          ...snapshot.harnesses[0]!,
          enabled: false,
          version: null,
          installState,
          authState: "unknown",
          connectivity: "unknown",
          selectedAccountId: null,
          accessSourceId: null,
        }],
      }).success).toBe(true);
    },
  );

  it("represents offline and read-only settings explicitly", () => {
    const snapshot = makeSnapshot();
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      access: { mode: "read_only", reason: "remote_policy" },
      supportedActions: [],
      harnesses: snapshot.harnesses.map((harness) => ({ ...harness, connectivity: "offline" })),
    }).success).toBe(true);
  });

  it("advertises only explicit, unique mutation capabilities", () => {
    const snapshot = makeSnapshot();
    expect(ProviderSettingsSupportedActionSchema.parse("set_route")).toBe("set_route");
    expect(snapshot.supportedActions).not.toContain("start_login");
    expect(snapshot.supportedActions).not.toContain("logout_account");
    expect(snapshot.supportedActions).not.toContain("remove_account");
    expect(snapshot.supportedActions).not.toContain("reassign_account");
    expect(snapshot.supportedActions).not.toContain("add_credit");
    expect(snapshot.supportedActions).not.toContain("submit_api_key");
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      supportedActions: [...snapshot.supportedActions, "set_route"],
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      supportedActions: ["unknown_action"],
    }).success).toBe(false);
  });

  it("never advertises mutations while settings are read-only", () => {
    const snapshot = makeSnapshot();
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      access: { mode: "read_only", reason: "runtime_unavailable" },
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      access: { mode: "read_only", reason: "runtime_unavailable" },
      supportedActions: [],
    }).success).toBe(true);
  });

  it("requires an explicit capability before future credit or API-key UI exists", () => {
    const snapshot = makeSnapshot();
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      supportedActions: [...snapshot.supportedActions, "add_credit"],
    }).success).toBe(true);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      gatewayPolicy: { ...snapshot.gatewayPolicy!, topUpEnabled: false },
      supportedActions: [...snapshot.supportedActions, "add_credit"],
    }).success).toBe(false);
    expect(ProviderSettingsSnapshotSchema.safeParse({
      ...snapshot,
      supportedActions: [...snapshot.supportedActions, "submit_api_key"],
    }).success).toBe(false);
  });

  const mutations: ProviderSettingsMutation[] = [
    {
      type: "add_harness",
      ...mutationBase,
      harness: "opencode",
      displayName: "OpenCode",
      route: { kind: "configurable", providerId: "anthropic", modelId: "anthropic/claude-opus-5" },
      accessSourceId: "source_matrix",
      accountId: null,
    },
    {
      type: "remove_harness",
      ...mutationBase,
      harnessInstanceId: "harness_hermes",
      confirmation: "remove_harness",
    },
    { type: "update_harness", ...mutationBase, harnessInstanceId: "harness_hermes", displayName: "Hermes Work" },
    { type: "set_harness_enabled", ...mutationBase, harnessInstanceId: "harness_hermes", enabled: false },
    {
      type: "set_route",
      ...mutationBase,
      harnessInstanceId: "harness_hermes",
      route: { kind: "configurable", providerId: "anthropic", modelId: "anthropic/claude-opus-5" },
      accessSourceId: "source_personal",
      accountId: "account_personal",
    },
    { type: "select_account", ...mutationBase, harnessInstanceId: "harness_hermes", accountId: "account_personal" },
    { type: "select_access_source", ...mutationBase, harnessInstanceId: "harness_hermes", accessSourceId: "source_matrix" },
    { type: "start_login", ...mutationBase, harnessInstanceId: "harness_hermes", accountId: null, method: "terminal" },
    { type: "logout_account", ...mutationBase, accountId: "account_personal" },
    {
      type: "remove_account",
      ...mutationBase,
      accountId: "account_personal",
      dependencyGuard,
      confirmation: "remove_account",
    },
    {
      type: "reassign_account",
      ...mutationBase,
      fromAccountId: "account_personal",
      target: { kind: "access_source", accessSourceId: "source_matrix" },
      scope: "all_dependencies",
      dependencyGuard,
    },
    { type: "set_gateway_budget", ...mutationBase, monthlyBudgetMicrousd: 2_000_000 },
    {
      type: "set_gateway_allowlist",
      ...mutationBase,
      allowedModelIds: ["anthropic/claude-opus-5"],
    },
  ];

  it.each(mutations)("accepts the revisioned, idempotent $type mutation", (mutation) => {
    expect(ProviderSettingsMutationSchema.safeParse(mutation).success).toBe(true);
  });

  it("requires idempotency, dependency guards, and explicit removal confirmation", () => {
    expect(ProviderSettingsMutationSchema.safeParse({
      type: "set_gateway_budget",
      expectedRevision: 12,
      monthlyBudgetMicrousd: 2_000_000,
    }).success).toBe(false);
    expect(ProviderSettingsMutationSchema.safeParse({
      type: "remove_account",
      ...mutationBase,
      accountId: "account_personal",
      dependencyGuard,
    }).success).toBe(false);
    expect(ProviderSettingsMutationSchema.safeParse({
      type: "remove_harness",
      ...mutationBase,
      harnessInstanceId: "harness_hermes",
    }).success).toBe(false);
  });

  it("requires an explicit route and access source when adding a harness", () => {
    expect(ProviderSettingsMutationSchema.safeParse({
      type: "add_harness",
      ...mutationBase,
      harness: "opencode",
      displayName: "OpenCode",
      accountId: null,
    }).success).toBe(false);
  });

  it("returns a safe connection attempt that can launch a visible terminal", () => {
    const attempt = {
      id: "attempt_123",
      harnessInstanceId: "harness_hermes",
      accountId: null,
      method: "terminal",
      state: "pending",
      action: { kind: "open_terminal", terminalSessionId: "provider-login-123" },
      expiresAt: later,
      safeFailure: null,
    } as const;
    expect(ProviderConnectionAttemptSchema.parse(attempt)).toEqual(attempt);
    expect(ProviderSettingsMutationResponseSchema.safeParse({
      kind: "login_attempt",
      snapshot: makeSnapshot(),
      attempt,
    }).success).toBe(true);
    expect(ProviderConnectionAttemptSchema.safeParse({ ...attempt, apiKey: "sk-secret" }).success).toBe(false);
  });

  it("represents browser login with an owner-gateway path, never a credential-bearing URL", () => {
    expect(ProviderConnectionAttemptActionSchema.safeParse({
      kind: "open_browser",
      authorizationPath: "/api/ai/providers/login-attempts/attempt_123/authorize",
    }).success).toBe(true);
    expect(ProviderConnectionAttemptActionSchema.safeParse({
      kind: "open_browser",
      authorizationUrl: "https://provider.example/authorize?access_token=secret",
    }).success).toBe(false);
  });
});

describe("Antigravity harness-owned account", () => {
  const modelId = "antigravity:gemini-4-neon-high";
  function antigravitySnapshot(): ProviderSettingsSnapshot {
    const snapshot = makeSnapshot();
    snapshot.modelProviders.push({ id: "antigravity", displayName: "Antigravity",
      models: [{ id: modelId, displayName: "Gemini 4 Neon (High)", enabled: true }] });
    snapshot.accessSources.push({
      id: "harness_antigravity", kind: "harness_profile", harness: "antigravity",
      fundingKind: "owner_account", providerId: "antigravity", accountId: null,
      displayName: "Antigravity account", readiness: readiness(), eligibleModelIds: [modelId],
      usage: { kind: "unavailable", authority: "unavailable", state: "not_applicable", scope: "access_source", reason: "provider_does_not_report", asOf: now },
    });
    snapshot.harnesses.push({
      id: "harness_antigravity", harness: "antigravity", displayName: "Antigravity", accentColor: null,
      enabled: true, version: null, installState: "installed", authState: "authenticated",
      loginMethods: ["terminal"], recommendedLoginMethod: "terminal", connectivity: "online",
      accountIds: [], selectedAccountId: null, accessSourceId: "harness_antigravity",
      route: { kind: "fixed", providerId: "antigravity", modelId }, activeChatCount: 0,
    });
    snapshot.configurationHarnessKinds = ["claude", "codex", "hermes", "openclaw", "pi", "opencode", "antigravity"];
    snapshot.harnessCatalog = snapshot.harnessCatalog.map(entry => ({ ...entry, available: true,
      runnable: false, setupAction: entry.installState === "installed" ? "retry" : "install", safeReason: "not_installed" }));
    return snapshot;
  }

  it("accepts an owner-funded Antigravity profile on a fixed route without changing the generic catalog", () => {
    const parsed = ProviderSettingsSnapshotSchema.parse(antigravitySnapshot());
    expect(parsed.harnessCatalog).toHaveLength(4);
    expect(parsed.harnessCatalog.map(entry => entry.harness)).not.toContain("antigravity");
    const harness = parsed.harnesses.find(item => item.harness === "antigravity")!;
    const source = parsed.accessSources.find(item => item.id === "harness_antigravity")!;
    expect(isAntigravityNativeRoute(harness, source)).toBe(true);
    expect(isSupportedGenericHarnessCredentialRoute(harness, source)).toBe(true);
  });

  it.each([
    ["Matrix funding", { fundingKind: "matrix_included" as const }],
    ["a provider account", { accountId: "account_personal" }],
    ["an API key", { fundingKind: "owner_api_key" as const }],
    ["another provider", { providerId: "anthropic", eligibleModelIds: ["anthropic/claude-opus-5"] }],
  ])("rejects an Antigravity profile funded through %s", (_label, override) => {
    const snapshot = antigravitySnapshot();
    snapshot.harnesses.pop();
    Object.assign(snapshot.accessSources.at(-1)!, override);
    expect(ProviderSettingsSnapshotSchema.safeParse(snapshot).success).toBe(false);
  });

  it("rejects Antigravity in the generic harness catalog", () => {
    const snapshot = antigravitySnapshot();
    snapshot.harnessCatalog = [...snapshot.harnessCatalog.slice(0, 3),
      { ...snapshot.harnessCatalog[3]!, harness: "antigravity" as never }];
    expect(ProviderSettingsSnapshotSchema.safeParse(snapshot).success).toBe(false);
  });

  it("accepts only the exact fixed Antigravity route through its own profile", () => {
    const snapshot = antigravitySnapshot();
    const harness = snapshot.harnesses.at(-1)!;
    const source = snapshot.accessSources.at(-1)!;
    const reject = [
      [{ ...harness, route: { ...harness.route, kind: "configurable" as const } }, source],
      [{ ...harness, accessSourceId: "other" }, source],
      [{ ...harness, route: { ...harness.route, modelId: "antigravity:retired" } }, source],
      [{ ...harness, harness: "pi" as const }, source],
      [harness, { ...source, harness: "pi" as const }],
      [harness, { ...source, accountId: "account_personal" }],
      [harness, { ...source, kind: "provider_account" as const }],
      [harness, null],
    ] as const;
    for (const [candidate, candidateSource] of reject) {
      expect(isAntigravityNativeRoute(candidate, candidateSource)).toBe(false);
    }
    expect(isSupportedGenericHarnessCredentialRoute({ ...harness, route: { ...harness.route, kind: "configurable" } }, source)).toBe(false);
    expect(isNativeGenericHarnessCredentialRoute(harness, source)).toBe(false);
  });
});
