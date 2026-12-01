import { mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AiProviderSnapshotV3Schema,
  ProviderSettingsSnapshotSchema,
  type AiProviderSnapshotV3,
  type FundedAiEffectivePolicy,
  type FundedAiFundingSummary,
  type ProviderDependencyCounts,
} from "@matrix-os/contracts";
import {
  ProviderSettingsStore,
  ProviderSettingsStoreError,
  type ProviderAccountDependencyCoordinator,
  type ProviderAccountLifecycleCoordinator,
  type ProviderLoginCoordinator,
  type ProviderSettingsRuntimeCoordinator,
} from "../../packages/gateway/src/ai-providers/provider-settings-store.js";
import { bindNativeAccountMetadata, nativeAccountPrincipalFingerprint } from "../../packages/gateway/src/ai-providers/native-account-metadata-binding.js";
import { normalizeCodexNativeAccountMetadata, type CodexNativeAccountMetadataReader } from "../../packages/gateway/src/ai-providers/codex-native-account-metadata.js";
import type { ClaudeNativeAccountMetadataReader } from "../../packages/gateway/src/ai-providers/claude-native-account-metadata.js";
import { createProviderDriverInventoryReader } from "../../packages/gateway/src/ai-providers/provider-driver-inventory.js";
import { bindOwnerRouteToChatModel, resolveCurrentOwnerRoute } from "../../packages/gateway/src/collaboration/shared-run-owner-source.js";
import { claudeFallbackCatalog } from "../../packages/gateway/src/chat/claude-model-catalog.js";
import { OWNER_OPENAI_MODEL_IDS } from "../../packages/gateway/src/ai-providers/model-catalog.js";
import type { GenericHarnessModelCatalog } from "../../packages/gateway/src/ai-providers/generic-harness-model-catalog.js";
import { FundedAiFundingSummaryClientError } from "../../packages/gateway/src/funded-ai-funding-summary-client.js";
import {
  PROVIDER_SETTINGS_NOW as NOW,
  providerReady as ready,
  providerSettingsCanonicalFixture,
} from "./provider-settings-test-support.js";

function authoritativeMatrixFunding(): {
  funding: FundedAiFundingSummary;
  policy: FundedAiEffectivePolicy;
} {
  const funding: FundedAiFundingSummary = {
    asOf: NOW.toISOString(),
    periodStart: "2026-08-01T00:00:00.000Z",
    monthlyBudgetMicrousd: 5_000_000,
    settledThisMonthMicrousd: 0,
    reservedMicrousd: 0,
    reservedThisMonthMicrousd: 0,
    promotionalBalanceMicrousd: 5_000_000,
    addonBalanceMicrousd: 0,
    creditBalanceMicrousd: 5_000_000,
    fundingShortfallMicrousd: 0,
    remainingBalanceMicrousd: 5_000_000,
    remainingBudgetMicrousd: 5_000_000,
  };
  return {
    funding,
    policy: {
      enabled: true,
      globalRevision: 1,
      runtimeRevision: 1,
      allowedModelIds: ["anthropic/claude-sonnet-5"],
      monthlyBudgetMicrousd: funding.monthlyBudgetMicrousd,
      checkedAt: NOW.toISOString(),
      staleAfter: "2026-08-30T10:01:00.000Z",
    },
  };
}

describe("ProviderSettingsStore", () => {
  let homePath: string;
  let privateRootPath: string;
  let canonical: AiProviderSnapshotV3;
  let dependencyCounts: Omit<ProviderDependencyCounts, "harnessInstanceCount">;
  let dependencies: ProviderAccountDependencyCoordinator;
  let lifecycle: ProviderAccountLifecycleCoordinator;
  let login: ProviderLoginCoordinator;
  let runtime: ProviderSettingsRuntimeCoordinator;

  beforeEach(async () => {
    homePath = await mkdtemp(join(tmpdir(), "provider-settings-store-"));
    privateRootPath = join(dirname(homePath), `.matrix-private-${homePath.split("-").at(-1)}`);
    canonical = providerSettingsCanonicalFixture();
    dependencyCounts = { activeChatCount: 0, resumableChatCount: 0 };
    dependencies = {
      getAccountDependencies: vi.fn(async ({ harnessInstanceIds }) => ({
        ...dependencyCounts,
        harnessInstanceCount: harnessInstanceIds.length,
      })),
      reassignDependencies: vi.fn(async () => undefined),
    };
    const disconnect = async (accountId: string) => {
        canonical = AiProviderSnapshotV3Schema.parse({
          ...canonical,
          revision: canonical.revision + 1,
          accounts: canonical.accounts.map((account) => account.id === accountId ? {
            ...account,
            authMethod: null,
            state: "setup_required",
            checkedAt: null,
            staleAfter: null,
            action: "connect",
          } : account),
          accessSources: canonical.accessSources.map((source) => source.id === "owner_anthropic_profile" ? {
            ...source,
            state: "setup_required",
            checkedAt: null,
            staleAfter: null,
            action: "connect",
          } : source),
          instances: canonical.instances.map((instance) => instance.accountId === accountId ? {
            ...instance,
            readiness: {
              state: "setup_required",
              checkedAt: null,
              staleAfter: null,
              action: "connect",
              safeReason: null,
            },
            defaultModelId: null,
          } : instance),
        });
    };
    lifecycle = {
      supportedActions: vi.fn((account) => account.authenticated
        ? ["logout_account", "remove_account"]
        : ["remove_account"]),
      logout: vi.fn(async ({ account }) => await disconnect(account.id)),
      remove: vi.fn(async ({ account }) => await disconnect(account.id)),
    };
    login = {
      supportedMethods: vi.fn(() => ["terminal", "oauth", "api_key"]),
      startLogin: vi.fn(async ({ mutation }) => ({
        id: "attempt_real_terminal_1",
        harnessInstanceId: mutation.harnessInstanceId,
        accountId: mutation.accountId,
        method: mutation.method,
        state: "pending",
        action: { kind: "open_terminal", terminalSessionId: "terminal_real_1" },
        expiresAt: new Date(NOW.getTime() + 10 * 60_000).toISOString(),
        safeFailure: null,
      })),
    };
    runtime = {
      supportedActions: [
        "add_harness",
        "update_harness",
        "set_harness_enabled",
        "set_route",
        "select_account",
        "select_access_source",
        "set_gateway_budget",
        "set_gateway_allowlist",
      ],
      isRecoveryReady: vi.fn(() => true),
      applyConfiguration: vi.fn(async () => undefined),
      rollbackConfiguration: vi.fn(async () => undefined),
    };
  });

  afterEach(async () => {
    await rm(homePath, { recursive: true, force: true });
    await rm(privateRootPath, { recursive: true, force: true });
  });

  function createStore(options: {
    withDependencies?: boolean;
    withLifecycle?: boolean;
    withLogin?: boolean;
    withRuntime?: boolean;
    snapshot?: () => AiProviderSnapshotV3;
    fundingSummary?: { funding: FundedAiFundingSummary; policy: FundedAiEffectivePolicy } | Error;
    onFundingSummaryRead?: () => void;
    upstreamPreference?: import("@matrix-os/contracts").FundedAiUpstreamPreferenceView;
    setUpstreamPreference?: ReturnType<typeof vi.fn>;
    genericModelCatalog?: GenericHarnessModelCatalog | Error;
    prepareSharedAiRouteChange?: () => Promise<void>;
    claudeNativeAccountMetadataReader?: ClaudeNativeAccountMetadataReader;
    codexNativeAccountMetadataReader?: CodexNativeAccountMetadataReader;
  } = {}) {
    let nextId = 0;
    return new ProviderSettingsStore({
      homePath,
      privateRootPath,
      providerSnapshotReader: {
        getSnapshot: async () => structuredClone((options.snapshot ?? (() => canonical))()),
      },
      dependencyCoordinator: options.withDependencies === false ? undefined : dependencies,
      accountLifecycle: options.withLifecycle === false ? undefined : lifecycle,
      loginCoordinator: options.withLogin === false ? undefined : login,
      runtimeCoordinator: options.withRuntime === false ? undefined : runtime,
      ...(options.prepareSharedAiRouteChange ? { prepareSharedAiRouteChange: options.prepareSharedAiRouteChange } : {}),
      ...(options.claudeNativeAccountMetadataReader ? { claudeNativeAccountMetadataReader: options.claudeNativeAccountMetadataReader } : {}),
      ...(options.codexNativeAccountMetadataReader ? { codexNativeAccountMetadataReader: options.codexNativeAccountMetadataReader } : {}),
      fundingSummaryReader: options.fundingSummary === undefined ? undefined : {
        getFundingSummary: vi.fn(async () => {
          options.onFundingSummaryRead?.();
          if (options.fundingSummary instanceof Error) throw options.fundingSummary;
          return { ...options.fundingSummary!, ...(options.upstreamPreference
            ? { upstreamPreference: options.upstreamPreference }
            : {}) };
        }),
        ...(options.setUpstreamPreference ? { setUpstreamPreference: options.setUpstreamPreference } : {}),
      },
      genericModelCatalogReader: options.genericModelCatalog === undefined ? undefined : {
        getCatalog: vi.fn(async () => {
          if (options.genericModelCatalog instanceof Error) throw options.genericModelCatalog;
          return structuredClone(options.genericModelCatalog!);
        }),
      },
      now: () => NOW,
      idGenerator: () => `generated_${++nextId}`,
    });
  }

  it("observes only the requested native harness identities for a scoped admission read", async () => {
    const claudeReader = Object.assign(vi.fn(async () => null), { readSignedOut: vi.fn(async () => null) });
    const store = createStore({ claudeNativeAccountMetadataReader: claudeReader as unknown as ClaudeNativeAccountMetadataReader });
    await store.getSnapshot({ includeNativeAccountMetadata: true, includeNativeAccountUsage: false, nativeAccountHarnesses: ["codex"] });
    expect(claudeReader).not.toHaveBeenCalled();
    expect(claudeReader.readSignedOut).not.toHaveBeenCalled();
    await store.getSnapshot({ includeNativeAccountMetadata: true, includeNativeAccountUsage: false });
    expect(claudeReader).toHaveBeenCalledTimes(1);
  });

  it("drains shared project AI before persisting a route-authority mutation", async () => {
    const prepareSharedAiRouteChange = vi.fn(async () => undefined);
    const store = createStore({ prepareSharedAiRouteChange });
    const snapshot = await store.getSnapshot();
    await store.mutate({
      type: "set_gateway_budget",
      expectedRevision: snapshot.revision,
      idempotencyKey: "drain_shared_ai_before_budget_change",
      monthlyBudgetMicrousd: 7_000_000,
    });
    expect(prepareSharedAiRouteChange).toHaveBeenCalledOnce();
  });

  it("binds the saved Settings revision to the canonical collaboration snapshot", async () => {
    const store = createStore();
    const initial = await store.getSnapshot();
    await store.mutate({
      type: "set_gateway_budget",
      expectedRevision: initial.revision,
      idempotencyKey: "advance_settings_revision_for_collaboration",
      monthlyBudgetMicrousd: 7_000_000,
    });

    const collaboration = await store.getCanonicalCollaborationSnapshot();

    expect(collaboration.revision).toBe(1);
    expect(collaboration.active).toEqual({
      providerInstanceId: "kernel_owner",
      accessSourceId: "owner_anthropic_profile",
      modelId: "claude-opus-5",
    });
    expect(canonical.revision).toBe(7);
  });

  it("uses the saved Claude subscription instead of credential-priority owner key inventory", async () => {
    const profile = canonical.accessSources.find((source) => source.id === "owner_anthropic_profile")!;
    const account = canonical.accounts.find((candidate) => candidate.id === "owner_anthropic")!;
    const ownerInstance = canonical.instances.find((instance) => instance.id === "kernel_owner")!;
    const unknown = { state: "unknown" as const, checkedAt: null, staleAfter: null,
      action: "retry" as const, safeReason: "unknown" as const };
    canonical.accessSources.push(
      { ...profile, ...unknown, id: "owner_claude_profile" },
      { ...profile, id: "owner_anthropic_key", fundingKind: "owner_api_key" },
    );
    canonical.accounts.push({ ...account, ...unknown, id: "owner_claude_profile" });
    canonical.instances.push(
      { ...ownerInstance, id: "claude_native", driverId: "claude_code", accountId: "owner_claude_profile",
        accessSourceId: "owner_claude_profile", readiness: unknown, defaultModelId: null },
      { ...ownerInstance, id: "kernel_key", accessSourceId: "owner_anthropic_key" },
    );
    for (const model of canonical.models) {
      model.eligibleAccessSourceIds.push("owner_claude_profile", "owner_anthropic_key");
      const policy = model.dataPolicies.find((candidate) => candidate.accessSourceId === "owner_anthropic_profile")!;
      model.dataPolicies.push(
        { ...policy, accessSourceId: "owner_claude_profile" },
        { ...policy, accessSourceId: "owner_anthropic_key" },
      );
    }
    canonical.active = {
      providerInstanceId: "kernel_key",
      accessSourceId: "owner_anthropic_key",
      modelId: "claude-opus-5",
    };
    const metadata = bindNativeAccountMetadata({
      accountLabel: "owner@example.test",
      authMethod: "terminal",
      connectionDetails: { email: "owner@example.test", planName: "Claude Max" },
      checkedAt: NOW.toISOString(),
      staleAfter: new Date(NOW.getTime() + 30_000).toISOString(),
    }, async () => true, "claude-owner-principal");
    const store = createStore({ claudeNativeAccountMetadataReader: async () => metadata });
    await store.getSnapshot();
    const saved = JSON.parse(await readFile(store.configurationPath, "utf8")) as {
      harnesses: Array<{ harness: string; accessSourceId: string | null; selectedAccountId: string | null }>;
    };
    const claude = saved.harnesses.find((harness) => harness.harness === "claude")!;
    claude.accessSourceId = "owner_claude_profile";
    claude.selectedAccountId = "owner_claude_profile";
    await writeFile(store.configurationPath, `${JSON.stringify(saved)}\n`);

    const collaboration = await store.getCanonicalCollaborationSnapshot();
    expect(collaboration).toMatchObject({
      active: {
        providerInstanceId: "claude_native",
        accessSourceId: "owner_claude_profile",
        modelId: "claude-opus-5",
      },
      accessSources: expect.arrayContaining([expect.objectContaining({
        id: "owner_claude_profile",
        state: "ready",
      })]),
      instances: expect.arrayContaining([expect.objectContaining({
        id: "claude_native",
        readiness: expect.objectContaining({ state: "ready" }),
      })]),
    });
    expect(resolveCurrentOwnerRoute(collaboration, NOW.getTime())).not.toBeNull();
  });

  it("uses the saved Codex route when the live inventory still prefers Claude", async () => {
    const profile = canonical.accessSources.find((source) => source.id === "owner_anthropic_profile")!;
    const account = canonical.accounts.find((candidate) => candidate.id === "owner_anthropic")!;
    const ownerInstance = canonical.instances.find((instance) => instance.id === "kernel_owner")!;
    const model = canonical.models.find((candidate) => candidate.id === "claude-opus-5")!;
    canonical = AiProviderSnapshotV3Schema.parse({
      ...canonical,
      accessSources: [...canonical.accessSources, {
        ...profile,
        id: "owner_openai_profile",
        vendor: "openai",
        fundingKind: "owner_api_key",
        eligibleModelIds: ["gpt-5"],
      }],
      accounts: [...canonical.accounts, {
        ...account,
        id: "owner_codex",
        vendor: "openai",
      }],
      drivers: [...canonical.drivers, {
        ...canonical.drivers.find((driver) => driver.id === "claude_code")!,
        id: "codex",
        displayName: "Codex",
      }],
      instances: [...canonical.instances, {
        ...ownerInstance,
        id: "codex_owner",
        driverId: "codex",
        vendor: "openai",
        accountId: "owner_codex",
        accessSourceId: "owner_openai_profile",
        modelIds: ["gpt-5"],
        defaultModelId: "gpt-5",
      }],
      models: [...canonical.models, {
        ...model,
        id: "gpt-5",
        vendor: "openai",
        eligibleAccessSourceIds: ["owner_openai_profile"],
        dataPolicies: [{
          accessSourceId: "owner_openai_profile",
          route: "owner_direct",
          disclosureKey: "owner-openai",
        }],
      }],
      active: {
        providerInstanceId: "kernel_owner",
        accessSourceId: "owner_anthropic_profile",
        modelId: "claude-opus-5",
      },
    });
    const store = createStore();
    await store.getSnapshot();
    const saved = JSON.parse(await readFile(store.configurationPath, "utf8")) as {
      harnesses: Array<{
        harness: string;
        enabled: boolean;
        enablementOrigin?: "generated_default" | "owner_configuration";
      }>;
    };
    const claude = saved.harnesses.find((harness) => harness.harness === "claude")!;
    const codex = saved.harnesses.find((harness) => harness.harness === "codex")!;
    Object.assign(claude, { enabled: false, enablementOrigin: "owner_configuration" });
    Object.assign(codex, { enabled: true, enablementOrigin: "owner_configuration" });
    await writeFile(store.configurationPath, `${JSON.stringify(saved)}\n`);

    await expect(store.getCanonicalCollaborationSnapshot()).resolves.toMatchObject({
      active: {
        providerInstanceId: "codex_owner",
        accessSourceId: "owner_openai_profile",
        modelId: "gpt-5",
      },
    });

    // Both agents are usable; the Chat binding, not a global default, chooses
    // the route. This is the production failure when inventory.active is empty.
    Object.assign(claude, { enabled: true, enablementOrigin: "owner_configuration" });
    // Production Settings offers provider-default, independently of native
    // model/list IDs such as gpt-5. Do not insert native IDs into Settings.
    const settingsModel = OWNER_OPENAI_MODEL_IDS[0];
    Object.assign(codex, { route: { kind: "fixed", providerId: "openai", modelId: settingsModel } });
    canonical.accessSources.find((source) => source.id === "owner_openai_profile")!.eligibleModelIds = [settingsModel];
    const codexInstance = canonical.instances.find((instance) => instance.id === "codex_owner")!;
    Object.assign(codexInstance, { modelIds: [settingsModel], defaultModelId: settingsModel });
    canonical.models.find((model) => model.id === "gpt-5")!.id = settingsModel;
    canonical.active = { providerInstanceId: null, accessSourceId: null, modelId: null };
    await writeFile(store.configurationPath, `${JSON.stringify(saved)}\n`);
    for (const [driverKind, modelId, providerInstanceId, accessSourceId] of [
      ["codex", "gpt-5", "codex_owner", "owner_openai_profile"],
      ["claude_code", "claude-sonnet-5", "kernel_owner", "owner_anthropic_profile"],
    ] as const) {
      const snapshot = await store.getCanonicalCollaborationSnapshot({
        collaborationChatRoute: { driverKind, modelId },
      });
      expect(snapshot.active).toEqual({ providerInstanceId, accessSourceId,
        modelId: driverKind === "codex" ? settingsModel : "claude-opus-5" });
      expect(bindOwnerRouteToChatModel(resolveCurrentOwnerRoute(snapshot, NOW.getTime()), { driverKind, modelId }))
        .toMatchObject({ providerInstanceId, providerAccessSourceId: accessSourceId, modelId });
    }
    for (const modelId of ["default", "opus", "sonnet"]) {
      expect(claudeFallbackCatalog().models.map((model) => model.id)).toContain(modelId);
      const snapshot = await store.getCanonicalCollaborationSnapshot({
        collaborationChatRoute: { driverKind: "claude_code", modelId },
      });
      expect(snapshot.active).toEqual({
        providerInstanceId: "kernel_owner", accessSourceId: "owner_anthropic_profile", modelId: "claude-opus-5",
      });
      expect(snapshot.models.some((model) => model.id === modelId)).toBe(false);
      expect(bindOwnerRouteToChatModel(resolveCurrentOwnerRoute(snapshot, NOW.getTime()), {
        driverKind: "claude_code", modelId,
      })?.modelId).toBe(modelId);
    }
    // A bound Chat must never switch to the other ready agent when its own is off.
    claude.enabled = false;
    await writeFile(store.configurationPath, `${JSON.stringify(saved)}\n`);
    await expect(store.getCanonicalCollaborationSnapshot({
      collaborationChatRoute: { driverKind: "claude_code", modelId: "claude-sonnet-5" },
    })).resolves.toMatchObject({ active: { providerInstanceId: null, accessSourceId: null, modelId: null } });
  });

  it("uses a verified consent-bound Codex subscription when raw inventory readiness is unknown", async () => {
    const profile = canonical.accessSources.find((source) => source.id === "owner_anthropic_profile")!;
    const account = canonical.accounts.find((candidate) => candidate.id === "owner_anthropic")!;
    const ownerInstance = canonical.instances.find((instance) => instance.id === "kernel_owner")!;
    const model = canonical.models.find((candidate) => candidate.id === "claude-opus-5")!;
    const unknown = { state: "unknown" as const, checkedAt: null, staleAfter: null,
      action: "retry" as const, safeReason: "unknown" as const };
    canonical = AiProviderSnapshotV3Schema.parse({
      ...canonical,
      accessSources: [...canonical.accessSources, { ...profile, ...unknown, id: "owner_openai_profile",
        vendor: "openai", fundingKind: "owner_account", eligibleModelIds: ["gpt-5"] }],
      accounts: [...canonical.accounts, { ...account, ...unknown, id: "owner_codex", vendor: "openai",
        authMethod: "provider_profile" }],
      drivers: [...canonical.drivers, { ...canonical.drivers.find((driver) => driver.id === "claude_code")!,
        id: "codex", displayName: "Codex" }],
      instances: [...canonical.instances, { ...ownerInstance, id: "codex_owner", driverId: "codex", vendor: "openai",
        accountId: "owner_codex", accessSourceId: "owner_openai_profile", modelIds: ["gpt-5"],
        defaultModelId: null, readiness: unknown }],
      models: [...canonical.models, { ...model, id: "gpt-5", vendor: "openai",
        eligibleAccessSourceIds: ["owner_openai_profile"], dataPolicies: [{ accessSourceId: "owner_openai_profile",
          route: "owner_direct", disclosureKey: "owner-openai" }] }],
    });
    const metadata = bindNativeAccountMetadata(normalizeCodexNativeAccountMetadata(
      { account: { type: "chatgpt", email: "owner@example.test", planType: "pro" } }, {}, NOW,
    )!, async () => true, "private-owner-principal");
    const onFundingSummaryRead = vi.fn();
    const store = createStore({ codexNativeAccountMetadataReader: async () => metadata,
      fundingSummary: new Error("Matrix funding unavailable"), onFundingSummaryRead });
    await store.getSnapshot();
    onFundingSummaryRead.mockClear();
    const saved = JSON.parse(await readFile(store.configurationPath, "utf8")) as {
      revision: number;
      harnesses: Array<{ harness: string; enabled: boolean; enablementOrigin?: "generated_default" | "owner_configuration";
        nativeAccountGeneration?: string; nativeAccountConsentRevision?: number }>;
    };
    Object.assign(saved.harnesses.find((harness) => harness.harness === "claude")!, {
      enabled: false, enablementOrigin: "owner_configuration",
    });
    Object.assign(saved.harnesses.find((harness) => harness.harness === "codex")!, {
      enabled: true, enablementOrigin: "owner_configuration",
      nativeAccountGeneration: nativeAccountPrincipalFingerprint(metadata)!,
      nativeAccountConsentRevision: saved.revision,
    });
    await writeFile(store.configurationPath, `${JSON.stringify(saved)}\n`);

    const admittedSnapshot = await store.getCanonicalCollaborationSnapshot({ suppressFundedProbes: true });
    expect(admittedSnapshot).toMatchObject({
      active: { providerInstanceId: "codex_owner", accessSourceId: "owner_openai_profile", modelId: "gpt-5" },
    });
    const admittedRoute = resolveCurrentOwnerRoute(admittedSnapshot, NOW.getTime());
    expect(admittedRoute).not.toBeNull();
    expect(onFundingSummaryRead).not.toHaveBeenCalled();

    const savedClaude = saved.harnesses.find((harness) => harness.harness === "claude")!;
    savedClaude.enabled = true;
    canonical.active = { providerInstanceId: null, accessSourceId: null, modelId: null };
    await writeFile(store.configurationPath, `${JSON.stringify(saved)}\n`);
    await expect(store.getCanonicalCollaborationSnapshot({
      suppressFundedProbes: true,
      collaborationChatRoute: { driverKind: "codex", modelId: "gpt-5" },
    })).resolves.toMatchObject({
      active: { providerInstanceId: "codex_owner", accessSourceId: "owner_openai_profile", modelId: "gpt-5" },
    });
    savedClaude.enabled = false;
    await writeFile(store.configurationPath, `${JSON.stringify(saved)}\n`);

    const replacementMetadata = bindNativeAccountMetadata(normalizeCodexNativeAccountMetadata(
      { account: { type: "chatgpt", email: "replacement@example.test", planType: "pro" } }, {}, NOW,
    )!, async () => true, "private-owner-principal-replacement");
    const replacementGeneration = nativeAccountPrincipalFingerprint(replacementMetadata)!;
    Object.assign(saved.harnesses.find((harness) => harness.harness === "codex")!, {
      nativeAccountGeneration: replacementGeneration,
      nativeAccountConsentRevision: saved.revision,
    });
    await writeFile(store.configurationPath, `${JSON.stringify(saved)}\n`);
    const replacementStore = createStore({ codexNativeAccountMetadataReader: async () => replacementMetadata,
      fundingSummary: new Error("Matrix funding unavailable"), onFundingSummaryRead });
    const replacementSnapshot = await replacementStore.getCanonicalCollaborationSnapshot({ suppressFundedProbes: true });
    const replacementRoute = resolveCurrentOwnerRoute(replacementSnapshot, NOW.getTime());
    expect(replacementRoute).not.toBeNull();
    expect(replacementRoute?.routeGeneration).not.toBe(admittedRoute?.routeGeneration);

    const codex = saved.harnesses.find((harness) => harness.harness === "codex")!;
    delete codex.nativeAccountGeneration; delete codex.nativeAccountConsentRevision;
    await writeFile(store.configurationPath, `${JSON.stringify(saved)}\n`);
    await expect(store.getCanonicalCollaborationSnapshot({ suppressFundedProbes: true })).resolves.toMatchObject({
      active: { providerInstanceId: null, accessSourceId: null, modelId: null },
    });
  });

  it("keeps the provider inventory readable without falling back when the saved route expires", async () => {
    const store = createStore();
    await store.getSnapshot();
    const savedInstance = canonical.instances.find((instance) => instance.id === "kernel_owner")!;
    savedInstance.readiness = { ...ready, state: "expired", action: "connect", safeReason: "auth" };
    savedInstance.defaultModelId = null;

    await expect(store.getCanonicalCollaborationSnapshot()).resolves.toMatchObject({
      active: { providerInstanceId: null, accessSourceId: null, modelId: null },
      accessSources: expect.arrayContaining([
        expect.objectContaining({ id: "matrix_included", state: "ready" }),
      ]),
      instances: expect.arrayContaining([
        expect.objectContaining({ id: "kernel_owner", readiness: expect.objectContaining({ state: "expired" }) }),
      ]),
    });
  });

  it("delegates entitled upstream preference writes to platform truth without changing owner-file revision", async () => {
    const preference = { selectedUpstream: "cloudflare" as const, effectiveUpstream: "cloudflare" as const,
      revision: 4, updatedAt: NOW.toISOString(), validThrough: "2026-09-30T00:00:00.000Z" };
    const setUpstreamPreference = vi.fn(async () => ({ ...preference, selectedUpstream: "aws_bedrock" as const,
      effectiveUpstream: "aws_bedrock" as const, revision: 5 }));
    const store = createStore({ fundingSummary: authoritativeMatrixFunding(),
      snapshot: () => ({ ...canonical, upstreamPreference: preference }),
      setUpstreamPreference });
    const before = await store.getSnapshot();
    expect(before.supportedActions).toContain("set_gateway_upstream");
    expect(before.upstreamPreference).toEqual(preference);
    const response = await store.mutate({ type: "set_gateway_upstream", expectedRevision: before.revision,
      idempotencyKey: "upstream_1", expectedUpstreamRevision: 4, selectedUpstream: "aws_bedrock" });
    expect(setUpstreamPreference).toHaveBeenCalledWith({ idempotencyKey: "upstream_1",
      expectedRevision: 4, selectedUpstream: "aws_bedrock" });
    expect(response.snapshot).toMatchObject({ revision: before.revision,
      upstreamPreference: { selectedUpstream: "aws_bedrock", effectiveUpstream: "aws_bedrock", revision: 5 } });
    await expect(store.mutate({ type: "set_gateway_upstream", expectedRevision: before.revision,
      idempotencyKey: "upstream_1", expectedUpstreamRevision: 4, selectedUpstream: "aws_bedrock" }))
      .resolves.toMatchObject({ snapshot: { upstreamPreference: { revision: 5 } } });
    expect(setUpstreamPreference).toHaveBeenCalledTimes(2);
  });

  it("keeps the provider preference paired with canonical model readiness", async () => {
    const preference = { selectedUpstream: "aws_bedrock" as const, effectiveUpstream: "aws_bedrock" as const,
      revision: 4, updatedAt: NOW.toISOString(), validThrough: "2026-09-30T00:00:00.000Z",
      effectiveBedrockModelIds: ["bedrock/qualified-model"] };
    const store = createStore({ snapshot: () => ({ ...canonical, upstreamPreference: preference }),
      fundingSummary: authoritativeMatrixFunding(),
      upstreamPreference: { ...preference, effectiveUpstream: "cloudflare", effectiveBedrockModelIds: [] } });
    await expect(store.getSnapshot()).resolves.toMatchObject({ upstreamPreference: preference });
  });

  it("preserves platform preference revision conflicts for controller recovery", async () => {
    const preference = { selectedUpstream: "cloudflare" as const, effectiveUpstream: "cloudflare" as const,
      revision: 4, updatedAt: NOW.toISOString(), validThrough: "2026-09-30T00:00:00.000Z" };
    const setUpstreamPreference = vi.fn(async () => {
      throw new FundedAiFundingSummaryClientError("revision_conflict");
    });
    const store = createStore({ fundingSummary: authoritativeMatrixFunding(),
      snapshot: () => ({ ...canonical, upstreamPreference: preference }),
      setUpstreamPreference });
    const before = await store.getSnapshot();
    await expect(store.mutate({ type: "set_gateway_upstream", expectedRevision: before.revision,
      idempotencyKey: "upstream_conflict", expectedUpstreamRevision: 4,
      selectedUpstream: "aws_bedrock" })).rejects.toMatchObject({ code: "revision_conflict", status: 409 });
  });

  it("projects fresh V3 truth and persists owner configuration without readiness or usage copies", async () => {
    const store = createStore();
    const initial = await store.getSnapshot();
    expect(ProviderSettingsSnapshotSchema.safeParse(initial).success).toBe(true);
    expect(initial).toMatchObject({
      projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 7 },
      revision: 0,
      access: { mode: "writable" },
    });
    expect(initial.harnesses.map((harness) => ({
      harness: harness.harness,
      displayName: harness.displayName,
    }))).toEqual([{ harness: "claude", displayName: "Claude" }]);
    expect(initial.harnesses.some((harness) => harness.displayName === "Matrix Agent")).toBe(false);
    expect(initial.harnessCatalog).toEqual([
      expect.objectContaining({ harness: "hermes", available: false, runnable: false, safeReason: "runtime_not_supported" }),
      expect.objectContaining({ harness: "openclaw", available: false, runnable: false, safeReason: "runtime_not_supported" }),
      expect.objectContaining({ harness: "pi", available: false, runnable: false, safeReason: "runtime_not_supported" }),
      expect.objectContaining({ harness: "opencode", available: false, runnable: false, safeReason: "runtime_not_supported" }),
    ]);
    expect(initial.accessSources[0]!.usage).toMatchObject({
      kind: "unavailable",
      authority: "unavailable",
      reason: "ledger_not_available",
    });

    const fundedStore = createStore({ fundingSummary: authoritativeMatrixFunding() });
    const response = await fundedStore.mutate({
      type: "add_harness",
      expectedRevision: 0,
      idempotencyKey: "add_opencode_1",
      harness: "opencode",
      displayName: "OpenCode",
      route: { kind: "configurable", providerId: "anthropic", modelId: "claude-sonnet-5" },
      accessSourceId: "matrix_included",
      accountId: null,
    });
    expect(response.kind).toBe("snapshot");
    expect(response.snapshot.revision).toBe(1);
    expect(response.snapshot.harnesses).toEqual(expect.arrayContaining([
      expect.objectContaining({ harness: "opencode", enabled: false, installState: "missing" }),
    ]));
    const stored = await readFile(fundedStore.configurationPath, "utf8");
    expect((await stat(fundedStore.configurationPath)).mode & 0o777).toBe(0o600);
    expect(stored).not.toMatch(/"readiness"|"usage"|apiKey|accessToken/);
  });

  it("merges live Pi and OpenCode models as harness-owned access profiles", async () => {
    const source = {
      id: "harness_opencode_baseten",
      kind: "harness_profile" as const,
      harness: "opencode" as const,
      fundingKind: "owner_account" as const,
      providerId: "baseten",
      accountId: null,
      displayName: "OpenCode account",
      readiness: ready,
      eligibleModelIds: ["baseten:zai-org/GLM-5.3"],
      usage: {
        kind: "unavailable" as const,
        authority: "unavailable" as const,
        state: "not_applicable" as const,
        scope: "access_source" as const,
        reason: "provider_does_not_report" as const,
        asOf: NOW.toISOString(),
      },
    };
    const store = createStore({
      genericModelCatalog: {
        providers: [{
          id: "baseten",
          displayName: "Baseten",
          models: [{ id: "baseten:zai-org/GLM-5.3", displayName: "GLM-5.3", enabled: true }],
        }],
        accessSources: [source],
        failures: [],
      },
    });

    const projected = await store.getSnapshot();

    expect(ProviderSettingsSnapshotSchema.safeParse(projected).success).toBe(true);
    expect(projected.modelProviders).toContainEqual(expect.objectContaining({
      id: "baseten",
      models: [expect.objectContaining({ id: "baseten:zai-org/GLM-5.3" })],
    }));
    expect(projected.accessSources).toContainEqual(expect.objectContaining({
      id: "harness_opencode_baseten",
      kind: "harness_profile",
      harness: "opencode",
    }));
  });

  it("keeps a configured harness visible and offline when its live catalog fails", async () => {
    const discoveredProviders = Array.from({ length: 31 }, (_, index) => ({
      id: `provider_${index}`,
      displayName: `Provider ${index}`,
      models: [{
        id: `provider_${index}:model_${index}`,
        displayName: `Model ${index}`,
        enabled: true,
      }],
    }));
    const store = createStore({
      genericModelCatalog: {
        providers: discoveredProviders,
        accessSources: [{
          id: "harness_opencode_provider_30",
          kind: "harness_profile",
          harness: "opencode",
          fundingKind: "owner_account",
          providerId: "provider_30",
          accountId: null,
          displayName: "OpenCode account",
          readiness: ready,
          eligibleModelIds: ["provider_30:model_30"],
          usage: {
            kind: "unavailable",
            authority: "unavailable",
            state: "not_applicable",
            scope: "access_source",
            reason: "provider_does_not_report",
            asOf: NOW.toISOString(),
          },
        }],
        failures: ["opencode"],
      },
    });
    await mkdir(dirname(store.configurationPath), { recursive: true });
    await writeFile(store.configurationPath, JSON.stringify({
      schemaVersion: 1,
      revision: 4,
      harnesses: [{
        id: "harness_opencode",
        driverId: "opencode",
        harness: "opencode",
        displayName: "OpenCode",
        accentColor: null,
        enabled: true,
        selectedAccountId: null,
        accessSourceId: "harness_opencode_baseten",
        route: {
          kind: "configurable",
          providerId: "baseten",
          modelId: "baseten:zai-org/GLM-5.3",
        },
      }],
      accountProfiles: [],
      gatewayPolicy: null,
      receipts: [],
    }));

    const projected = await store.getSnapshot();

    expect(projected.harnesses).toContainEqual(expect.objectContaining({
      id: "harness_opencode",
      harness: "opencode",
      connectivity: "offline",
      enabled: false,
      accessSourceId: null,
      routeAvailability: "catalog_unavailable",
      route: {
        kind: "configurable",
        providerId: "baseten",
        modelId: "baseten:zai-org/GLM-5.3",
      },
    }));
    expect(projected.modelProviders).toContainEqual(expect.objectContaining({
      id: "baseten",
      models: [expect.objectContaining({ id: "baseten:zai-org/GLM-5.3" })],
    }));
    expect(projected.modelProviders).toHaveLength(32);
    expect(projected.accessSources).not.toContainEqual(expect.objectContaining({
      id: "harness_opencode_provider_30",
    }));
  });

  it("keeps a failed saved route visible when every provider catalog slot is protected", async () => {
    const discoveredProviders = Array.from({ length: 31 }, (_, index) => ({
      id: `provider_${index}`,
      displayName: `Provider ${index}`,
      models: [{
        id: `provider_${index}:model_${index}`,
        displayName: `Model ${index}`,
        enabled: true,
      }],
    }));
    const protectedHarnesses = discoveredProviders.map((provider, index) => ({
      id: `harness_pi_${index}`,
      driverId: "pi",
      harness: "pi",
      displayName: `Pi ${index}`,
      accentColor: null,
      enabled: false,
      selectedAccountId: null,
      accessSourceId: null,
      route: {
        kind: "configurable",
        providerId: provider.id,
        modelId: provider.models[0]!.id,
      },
    }));
    const store = createStore({
      genericModelCatalog: {
        providers: discoveredProviders,
        accessSources: [],
        failures: ["opencode"],
      },
    });
    await mkdir(dirname(store.configurationPath), { recursive: true });
    await writeFile(store.configurationPath, JSON.stringify({
      schemaVersion: 1,
      revision: 5,
      harnesses: [
        {
          id: "harness_pi_anthropic",
          driverId: "pi",
          harness: "pi",
          displayName: "Pi Anthropic",
          accentColor: null,
          enabled: false,
          selectedAccountId: null,
          accessSourceId: null,
          route: {
            kind: "configurable",
            providerId: "anthropic",
            modelId: "claude-sonnet-5",
          },
        },
        ...protectedHarnesses,
        {
          id: "harness_opencode_unavailable",
          driverId: "opencode",
          harness: "opencode",
          displayName: "OpenCode unavailable",
          accentColor: null,
          enabled: true,
          selectedAccountId: null,
          accessSourceId: "harness_opencode_baseten",
          route: {
            kind: "configurable",
            providerId: "baseten",
            modelId: "baseten:zai-org/GLM-5.3",
          },
        },
      ],
      accountProfiles: [],
      gatewayPolicy: null,
      receipts: [],
    }));

    const projected = await store.getSnapshot();

    expect(projected.modelProviders).toHaveLength(32);
    expect(projected.modelProviders).not.toContainEqual(expect.objectContaining({ id: "baseten" }));
    expect(projected.harnesses).toContainEqual(expect.objectContaining({
      id: "harness_opencode_unavailable",
      connectivity: "offline",
      accessSourceId: null,
      routeAvailability: "catalog_unavailable",
      route: {
        kind: "configurable",
        providerId: "baseten",
        modelId: "baseten:zai-org/GLM-5.3",
      },
    }));
  });

  it("fails a native credential-backed generic harness route closed when its catalog fails", async () => {
    const store = createStore({
      genericModelCatalog: { providers: [], accessSources: [], failures: ["opencode"] },
    });
    await mkdir(dirname(store.configurationPath), { recursive: true });
    await writeFile(store.configurationPath, JSON.stringify({
      schemaVersion: 1,
      revision: 6,
      harnesses: [{
        id: "harness_opencode_matrix",
        driverId: "opencode",
        harness: "opencode",
        displayName: "OpenCode Matrix",
        accentColor: null,
        enabled: true,
        selectedAccountId: "owner_anthropic",
        accessSourceId: "owner_anthropic_profile",
        route: {
          kind: "configurable",
          providerId: "anthropic",
          modelId: "claude-sonnet-5",
        },
      }],
      accountProfiles: [],
      gatewayPolicy: {
        accessSourceId: "matrix_included",
        monthlyBudgetMicrousd: null,
        allowedModelIds: ["claude-sonnet-5"],
        topUpEnabled: false,
      },
      receipts: [],
    }));

    const projected = await store.getSnapshot();

    expect(projected.accessSources).toContainEqual(expect.objectContaining({ id: "owner_anthropic_profile" }));
    expect(projected.harnesses).toContainEqual(expect.objectContaining({
      id: "harness_opencode_matrix",
      enabled: false,
      connectivity: "offline",
      accessSourceId: null,
      routeAvailability: "catalog_unavailable",
    }));
  });

  it.each([
    { persistedState: "enabled", enabled: true },
    { persistedState: "disabled", enabled: false },
  ])("keeps every $persistedState generic route visible and failed closed when the catalog reader rejects", async ({ enabled }) => {
    const store = createStore({ genericModelCatalog: new Error("private catalog failure") });
    await mkdir(dirname(store.configurationPath), { recursive: true });
    await writeFile(store.configurationPath, JSON.stringify({
      schemaVersion: 1,
      revision: 7,
      harnesses: ["pi", "opencode"].map((harness) => ({
        id: `harness_${harness}_saved`,
        driverId: harness,
        harness,
        displayName: `${harness} saved`,
        accentColor: null,
        enabled,
        selectedAccountId: null,
        accessSourceId: "matrix_included",
        route: {
          kind: "configurable",
          providerId: "baseten",
          modelId: "baseten:zai-org/GLM-5.3",
        },
      })),
      accountProfiles: [],
      gatewayPolicy: null,
      receipts: [],
    }));

    const projected = await store.getSnapshot();

    expect(projected.harnesses).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "harness_pi_saved",
        enabled: false,
        connectivity: "offline",
        accessSourceId: null,
        routeAvailability: "catalog_unavailable",
      }),
      expect.objectContaining({
        id: "harness_opencode_saved",
        enabled: false,
        connectivity: "offline",
        accessSourceId: null,
        routeAvailability: "catalog_unavailable",
      }),
    ]));
  });

  it("normalizes a persisted legacy Claude driver to canonical inventory for projection and login", async () => {
    canonical = AiProviderSnapshotV3Schema.parse({
      ...canonical,
      drivers: canonical.drivers.filter((driver) => driver.id === "claude_code"),
      instances: canonical.instances.map((instance) => ({ ...instance, driverId: "claude_code" })),
    });
    login.supportedMethods = vi.fn(({ driverId, installState }) =>
      driverId === "claude_code" && installState === "installed" ? ["terminal"] : []);
    const store = createStore({ fundingSummary: authoritativeMatrixFunding() });
    await mkdir(dirname(store.configurationPath), { recursive: true });
    await writeFile(store.configurationPath, JSON.stringify({
      schemaVersion: 1,
      revision: 0,
      harnesses: [{
        id: "harness_legacy_claude",
        driverId: "kernel",
        harness: "claude",
        displayName: "Claude",
        accentColor: null,
        enabled: true,
        selectedAccountId: null,
        accessSourceId: "matrix_included",
        route: { kind: "fixed", providerId: "anthropic", modelId: "claude-sonnet-5" },
      }],
      accountProfiles: [],
      gatewayPolicy: {
        accessSourceId: "matrix_included",
        monthlyBudgetMicrousd: null,
        allowedModelIds: ["claude-sonnet-5"],
        topUpEnabled: false,
      },
      receipts: [],
    }), { mode: 0o600 });

    const snapshot = await store.getSnapshot();
    expect(snapshot.supportedActions).toContain("start_login");
    expect(snapshot.harnesses).toContainEqual(expect.objectContaining({
      id: "harness_legacy_claude",
      harness: "claude",
      enabled: false,
      configuredEnabled: true,
      authState: "unknown",
      installState: "installed",
      loginMethods: ["terminal"],
      recommendedLoginMethod: "terminal",
    }));

    await expect(store.mutate({
      type: "start_login",
      expectedRevision: 0,
      idempotencyKey: "legacy_claude_login_1",
      harnessInstanceId: "harness_legacy_claude",
      accountId: null,
      method: "terminal",
    })).resolves.toMatchObject({
      kind: "login_attempt",
      snapshot: {
        harnesses: [expect.objectContaining({ enabled: false, configuredEnabled: true, installState: "installed" })],
      },
    });
    expect(login.startLogin).toHaveBeenCalledWith(expect.objectContaining({
      harness: expect.objectContaining({
        id: "harness_legacy_claude",
        driverId: "claude_code",
        harness: "claude",
        installState: "installed",
      }),
    }));

    await expect(store.mutate({
      type: "set_harness_enabled",
      expectedRevision: 1,
      idempotencyKey: "legacy_claude_disable_1",
      harnessInstanceId: "harness_legacy_claude",
      enabled: false,
    })).resolves.toMatchObject({
      kind: "snapshot",
      snapshot: { harnesses: [expect.objectContaining({ enabled: false })] },
    });
    await expect(store.mutate({
      type: "set_harness_enabled",
      expectedRevision: 2,
      idempotencyKey: "legacy_claude_enable_1",
      harnessInstanceId: "harness_legacy_claude",
      enabled: true,
    })).resolves.toMatchObject({
      kind: "snapshot",
      snapshot: { harnesses: [expect.objectContaining({ enabled: false, configuredEnabled: true })] },
    });
  });

  it("automatically reconciles newly installed real harnesses without restoring the synthetic kernel", async () => {
    const store = createStore();
    await store.getSnapshot();
    canonical.drivers.push(
      { id: "hermes", displayName: "Hermes", kind: "cli", installState: "installed", health: "ready", capabilities: ["tools"], setupActions: [] },
      { id: "opencode", displayName: "OpenCode", kind: "cli", installState: "installed", health: "ready", capabilities: ["tools"], setupActions: [] },
      { id: "pi", displayName: "Pi", kind: "cli", installState: "missing", health: "stopped", capabilities: ["tools"], setupActions: ["install"] },
    );

    const reconciled = await store.getSnapshot();

    expect(reconciled.harnesses.map((harness) => harness.harness)).toEqual([
      "claude",
      "hermes",
      "opencode",
    ]);
    expect(reconciled.harnesses).toEqual(expect.arrayContaining([
      expect.objectContaining({ harness: "hermes", enabled: false, installState: "installed" }),
      expect.objectContaining({ harness: "opencode", enabled: false, installState: "installed" }),
    ]));
    expect(reconciled.harnesses.some((harness) => harness.harness === "pi")).toBe(false);
    expect(reconciled.harnesses.some((harness) => harness.displayName === "Matrix Agent")).toBe(false);
  });

  it("migrates an existing synthetic kernel row to the detected Claude harness without breaking its stable id", async () => {
    const store = createStore();
    await mkdir(dirname(store.configurationPath), { recursive: true });
    await writeFile(store.configurationPath, JSON.stringify({
      schemaVersion: 1,
      revision: 4,
      harnesses: [{
        id: "harness_kernel",
        driverId: "kernel",
        harness: "claude",
        displayName: "Matrix Agent",
        accentColor: "orange",
        enabled: true,
        selectedAccountId: null,
        accessSourceId: "matrix_included",
        route: { kind: "fixed", providerId: "anthropic", modelId: "claude-sonnet-5" },
      }],
      accountProfiles: [],
      gatewayPolicy: {
        accessSourceId: "matrix_included",
        monthlyBudgetMicrousd: null,
        allowedModelIds: ["claude-sonnet-5"],
        topUpEnabled: false,
      },
      receipts: [],
    }), { mode: 0o600 });

    const migrated = await store.getSnapshot();
    const persisted = JSON.parse(await readFile(store.configurationPath, "utf8"));

    expect(migrated.revision).toBe(4);
    expect(migrated.harnesses).toEqual([
      expect.objectContaining({ id: "harness_kernel", harness: "claude", displayName: "Claude" }),
    ]);
    expect(persisted.harnesses).toEqual([
      expect.objectContaining({ id: "harness_kernel", driverId: "claude_code", displayName: "Claude" }),
    ]);
    expect(JSON.stringify(persisted)).not.toContain("Matrix Agent");
  });

  it("projects all four generic harness setup states from canonical inventory and runtime support", async () => {
    canonical.drivers.push(
      { id: "hermes", displayName: "Hermes", kind: "cli", installState: "installed", health: "ready", capabilities: ["tools"], setupActions: [] },
      { id: "openclaw", displayName: "OpenClaw", kind: "cli", installState: "missing", health: "stopped", capabilities: ["tools"], setupActions: ["install"] },
      { id: "pi", displayName: "Pi", kind: "cli", installState: "installed", health: "stopped", capabilities: ["tools"], setupActions: ["open_terminal"] },
      { id: "opencode", displayName: "OpenCode", kind: "cli", installState: "installed", health: "ready", capabilities: ["tools"], setupActions: [] },
    );
    runtime = { ...runtime, supportedHarnessKinds: ["hermes", "openclaw", "pi"] };

    const projected = await createStore().getSnapshot();

    expect(projected.harnessCatalog).toEqual([
      { harness: "hermes", displayName: "Hermes", installState: "installed", available: true, runnable: true, setupAction: "none", safeReason: null },
      { harness: "openclaw", displayName: "OpenClaw", installState: "missing", available: true, runnable: false, setupAction: "install", safeReason: "not_installed" },
      { harness: "pi", displayName: "Pi", installState: "installed", available: true, runnable: false, setupAction: "open_terminal", safeReason: "setup_required" },
      { harness: "opencode", displayName: "OpenCode", installState: "installed", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" },
    ]);
  });

  it("lets a registered installed direct adapter receive credentials from its selected route", async () => {
    const readDrivers = createProviderDriverInventoryReader({
      detectAgentInstallations: vi.fn(async () => ({
        agents: [{
          id: "opencode" as const,
          command: "opencode",
          displayName: "OpenCode",
          installState: "installed" as const,
          installed: true,
          authState: "unknown" as const,
          workspaceCompatibility: "not_applicable" as const,
          version: "1.16.0",
          errorCode: null,
        }],
      })),
      runtimeSource: vi.fn(async () => ({
        runtime: { selected: null, transition: null, options: [] },
        providers: [],
        messaging: { runtime: "hermes" as const, provider: null, model: null, configured: false },
      })),
    });
    canonical.drivers.push(...await readDrivers(AbortSignal.timeout(1_000)));
    runtime = { ...runtime, supportedHarnessKinds: ["opencode"] };

    const projected = await createStore().getSnapshot();

    expect(projected.harnessCatalog.find((entry) => entry.harness === "opencode")).toEqual({
      harness: "opencode",
      displayName: "OpenCode",
      installState: "installed",
      available: true,
      runnable: true,
      setupAction: "none",
      safeReason: null,
    });
  });

  it("projects authoritative promotional, add-on, reserved, and monthly budget truth without enabling top-ups", async () => {
    const fundingSummary: FundedAiFundingSummary = {
      asOf: NOW.toISOString(),
      periodStart: "2026-08-01T00:00:00.000Z",
      monthlyBudgetMicrousd: 5_000_000,
      settledThisMonthMicrousd: 1_000_000,
      reservedMicrousd: 250_000,
      reservedThisMonthMicrousd: 250_000,
      promotionalBalanceMicrousd: 2_000_000,
      addonBalanceMicrousd: 1_000_000,
      creditBalanceMicrousd: 3_000_000,
      fundingShortfallMicrousd: 500_000,
      remainingBalanceMicrousd: 2_250_000,
      remainingBudgetMicrousd: 3_750_000,
    };
    const policy: FundedAiEffectivePolicy = {
      enabled: true,
      globalRevision: 4,
      runtimeRevision: 2,
      allowedModelIds: ["anthropic/claude-sonnet-5", "anthropic/claude-opus-5"],
      monthlyBudgetMicrousd: fundingSummary.monthlyBudgetMicrousd,
      checkedAt: NOW.toISOString(),
      staleAfter: "2026-08-30T10:01:00.000Z",
    };
    const store = createStore({ fundingSummary: { funding: fundingSummary, policy } });
    const snapshot = await store.getSnapshot();
    expect(snapshot.accessSources.find((source) => source.id === "matrix_included")?.usage).toEqual({
      kind: "managed_credit",
      authority: "matrix_ledger",
      state: "current",
      scope: "owner_entitlement",
      currency: "USD",
      usedMicrousd: 1_000_000,
      remainingMicrousd: 2_250_000,
      limitMicrousd: 5_000_000,
      periodStartedAt: "2026-08-01T00:00:00.000Z",
      resetsAt: "2026-09-01T00:00:00.000Z",
      asOf: NOW.toISOString(),
      credit: {
        promotionalBalanceMicrousd: 2_000_000,
        addonBalanceMicrousd: 1_000_000,
        creditBalanceMicrousd: 3_000_000,
        reservedMicrousd: 250_000,
        fundingShortfallMicrousd: 500_000,
        remainingBalanceMicrousd: 2_250_000,
      },
      budget: {
        monthlyBudgetMicrousd: 5_000_000,
        settledThisMonthMicrousd: 1_000_000,
        reservedThisMonthMicrousd: 250_000,
        remainingBudgetMicrousd: 3_750_000,
      },
    });
    expect(snapshot.gatewayPolicy).toMatchObject({
      monthlyBudgetMicrousd: 5_000_000,
      allowedModelIds: ["claude-sonnet-5"],
      topUpEnabled: false,
    });
    expect(snapshot.accessSources.find((source) => source.id === "matrix_included")?.eligibleModelIds)
      .toEqual(["claude-sonnet-5"]);
    await expect(store.mutate({
      type: "add_harness",
      expectedRevision: snapshot.revision,
      idempotencyKey: "reject_owner_only_funded_model",
      harness: "opencode",
      displayName: "OpenCode owner-only route",
      route: { kind: "configurable", providerId: "anthropic", modelId: "claude-opus-5" },
      accessSourceId: "matrix_included",
      accountId: null,
    })).rejects.toMatchObject({ code: "invalid_route" });
    expect(snapshot.supportedActions).not.toContain("add_credit");
    expect(snapshot.supportedActions).not.toContain("set_gateway_budget");
    expect(snapshot.supportedActions).not.toContain("set_gateway_allowlist");

    const purchasable = await createStore({
      fundingSummary: {
        funding: { ...fundingSummary, topUpEnabled: true },
        policy,
      },
    }).getSnapshot();
    expect(purchasable.gatewayPolicy?.topUpEnabled).toBe(true);
    expect(purchasable.supportedActions).toContain("add_credit");
    await expect(store.mutate({
      type: "set_gateway_budget",
      expectedRevision: snapshot.revision,
      idempotencyKey: "platform_budget_is_read_only",
      monthlyBudgetMicrousd: 4_000_000,
    })).rejects.toMatchObject({ code: "runtime_unavailable" });
    await expect(store.mutate({
      type: "set_gateway_allowlist",
      expectedRevision: snapshot.revision,
      idempotencyKey: "platform_allowlist_is_read_only",
      allowedModelIds: ["anthropic/claude-sonnet-5"],
    })).rejects.toMatchObject({ code: "runtime_unavailable" });

    const stale = await createStore({
      fundingSummary: {
        funding: { ...fundingSummary, asOf: "2026-08-30T09:50:00.000Z" },
        policy,
      },
    }).getSnapshot();
    expect(stale.accessSources.find((source) => source.id === "matrix_included")?.usage)
      .toMatchObject({ kind: "managed_credit", state: "stale" });
  });

  it("shows ledger usage as unavailable instead of falling back to local estimates", async () => {
    const localStore = createStore();
    const localSnapshot = await localStore.getSnapshot();
    await localStore.mutate({
      type: "set_gateway_budget",
      expectedRevision: localSnapshot.revision,
      idempotencyKey: "stale_local_budget_1",
      monthlyBudgetMicrousd: 9_000_000,
    });

    const store = createStore({ fundingSummary: new Error("postgresql://secret@db.internal") });
    const snapshot = await store.getSnapshot();
    expect(snapshot.accessSources.find((source) => source.id === "matrix_included")?.usage).toMatchObject({
      kind: "unavailable",
      authority: "unavailable",
      reason: "ledger_not_available",
    });
    expect(snapshot.accessSources.find((source) => source.id === "matrix_included")?.eligibleModelIds)
      .toEqual([]);
    expect(snapshot.gatewayPolicy?.allowedModelIds).toEqual([]);
    expect(snapshot.gatewayPolicy?.monthlyBudgetMicrousd).toBeNull();
    expect(snapshot.harnesses.some((harness) => harness.accessSourceId === "matrix_included"))
      .toBe(false);

    const malformedSnapshot = await createStore({
      fundingSummary: { funding: {}, policy: {} } as unknown as {
        funding: FundedAiFundingSummary;
        policy: FundedAiEffectivePolicy;
      },
    }).getSnapshot();
    expect(malformedSnapshot.accessSources.find((source) => source.id === "matrix_included")?.usage)
      .toMatchObject({ kind: "unavailable", reason: "ledger_not_available" });
    expect(malformedSnapshot.gatewayPolicy).toMatchObject({
      allowedModelIds: [],
      monthlyBudgetMicrousd: null,
    });
  });

  it("is read-only and rejects cosmetic mutations without a runtime coordinator", async () => {
    const store = createStore({
      withRuntime: false,
      withLogin: false,
      withLifecycle: false,
      withDependencies: false,
    });
    const snapshot = await store.getSnapshot();
    expect(snapshot.access).toEqual({ mode: "read_only", reason: "runtime_unavailable" });
    expect(snapshot.supportedActions).toEqual([]);
    await expect(store.mutate({
      type: "set_gateway_budget",
      expectedRevision: 0,
      idempotencyKey: "budget_unwired_1",
      monthlyBudgetMicrousd: 1,
    })).rejects.toMatchObject({ code: "runtime_unavailable" });
  });

  it("fails reads closed while runtime receipt recovery is unresolved", async () => {
    runtime.isRecoveryReady = () => false;
    const store = createStore();
    await expect(store.getSnapshot()).rejects.toMatchObject({
      code: "runtime_unavailable",
      status: 503,
    });
    runtime.isRecoveryReady = () => true;
    await expect(store.getSnapshot()).resolves.toMatchObject({ revision: 0 });
  });

  it("explicit refresh retries blocked runtime recovery before admitting a Settings read", async () => {
    let ready = false;
    runtime.isRecoveryReady = () => ready;
    runtime.reconcilePending = vi.fn(async () => { ready = true; });
    const store = createStore();
    await expect(store.getSnapshot()).rejects.toMatchObject({ code: "runtime_unavailable" });
    expect(runtime.reconcilePending).not.toHaveBeenCalled();
    await expect(store.getSnapshot({ refresh: true })).resolves.toMatchObject({ revision: 0 });
    expect(runtime.reconcilePending).toHaveBeenCalledTimes(1);
    await store.getSnapshot({ refresh: true });
    expect(runtime.reconcilePending).toHaveBeenCalledTimes(1);
  });

  it("failed explicit recovery remains fail closed and exposes no ordinary enabled Settings snapshot", async () => {
    runtime.isRecoveryReady = () => false;
    runtime.reconcilePending = vi.fn(async () => { throw new Error("private recovery failure"); });
    const store = createStore();
    await expect(store.getSnapshot({ refresh: true })).rejects.toMatchObject({ code: "runtime_unavailable", status: 503 });
    expect(runtime.reconcilePending).toHaveBeenCalledTimes(1);
    await expect(store.getSnapshot()).rejects.toMatchObject({ code: "runtime_unavailable", status: 503 });
    expect(runtime.reconcilePending).toHaveBeenCalledTimes(1);
  });

  it("rejects missing, malformed, and stale canonical projections", async () => {
    expect(() => new ProviderSettingsStore({
      homePath,
      providerSnapshotReader: undefined as never,
    })).toThrow("Canonical provider snapshot reader is required");
    const stale = { ...canonical, refreshedAt: "2026-08-30T09:00:00.000Z" };
    await expect(createStore({ snapshot: () => stale }).getSnapshot())
      .rejects.toMatchObject({ code: "projection_unavailable" });
  });

  it("enforces revision concurrency and bounded idempotency", async () => {
    const store = createStore();
    const mutation = {
      type: "set_gateway_budget" as const,
      expectedRevision: 0,
      idempotencyKey: "budget_1",
      monthlyBudgetMicrousd: 2_000_000,
    };
    expect((await store.mutate(mutation)).snapshot.revision).toBe(1);
    expect((await store.mutate(mutation)).snapshot.revision).toBe(1);
    await expect(store.mutate({ ...mutation, monthlyBudgetMicrousd: 3_000_000 }))
      .rejects.toMatchObject({ code: "idempotency_conflict" });

    const results = await Promise.allSettled([
      store.mutate({ ...mutation, expectedRevision: 1, idempotencyKey: "budget_2", monthlyBudgetMicrousd: 3_000_000 }),
      store.mutate({ ...mutation, expectedRevision: 1, idempotencyKey: "budget_3", monthlyBudgetMicrousd: 4_000_000 }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected"))
      .toMatchObject({ reason: expect.objectContaining({ code: "revision_conflict" }) });
  });

  it("rolls runtime configuration back when canonical refresh fails", async () => {
    let reads = 0;
    const store = createStore({
      fundingSummary: authoritativeMatrixFunding(),
      snapshot: () => {
        reads += 1;
        if (reads === 2) throw new Error("refresh failed at /private/provider");
        return canonical;
      },
    });
    const mutation = {
      type: "add_harness" as const,
      expectedRevision: 0,
      idempotencyKey: "add_refresh_failure_1",
      harness: "opencode" as const,
      displayName: "OpenCode",
      route: { kind: "configurable" as const, providerId: "anthropic", modelId: "claude-sonnet-5" },
      accessSourceId: "matrix_included",
      accountId: null,
    };

    await expect(store.mutate(mutation)).rejects.toMatchObject({ code: "projection_unavailable" });
    expect(runtime.applyConfiguration).toHaveBeenCalledOnce();
    expect(runtime.rollbackConfiguration).toHaveBeenCalledOnce();
    expect(runtime.rollbackConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ mutation, idempotencyKey: mutation.idempotencyKey }),
    );
    expect((await store.getSnapshot()).revision).toBe(0);
  });

  it("rolls runtime configuration back when owner configuration persistence fails", async () => {
    const store = createStore({ fundingSummary: authoritativeMatrixFunding() });
    await store.getSnapshot();
    const tempPath = join(dirname(store.configurationPath), ".settings.json.tmp");
    const sentinelPath = join(homePath, "runtime-rollback-sentinel.txt");
    await writeFile(sentinelPath, "untouched");
    await symlink(sentinelPath, tempPath);
    const mutation = {
      type: "add_harness" as const,
      expectedRevision: 0,
      idempotencyKey: "add_persist_failure_1",
      harness: "opencode" as const,
      displayName: "OpenCode",
      route: { kind: "configurable" as const, providerId: "anthropic", modelId: "claude-sonnet-5" },
      accessSourceId: "matrix_included",
      accountId: null,
    };

    await expect(store.mutate(mutation)).rejects.toMatchObject({ code: "configuration_unavailable" });
    expect(runtime.applyConfiguration).toHaveBeenCalledOnce();
    expect(runtime.rollbackConfiguration).toHaveBeenCalledOnce();
    expect(await readFile(sentinelPath, "utf8")).toBe("untouched");
    await unlink(tempPath);
    expect((await store.getSnapshot()).revision).toBe(0);
  });

  it("fails closed without exposing a runtime compensation error", async () => {
    let reads = 0;
    runtime.rollbackConfiguration = vi.fn(async () => {
      throw new Error("rollback failed at /private/provider");
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const store = createStore({
      fundingSummary: authoritativeMatrixFunding(),
      snapshot: () => {
        reads += 1;
        if (reads === 2) throw new Error("canonical refresh failed");
        return canonical;
      },
    });

    try {
      await expect(store.mutate({
        type: "add_harness",
        expectedRevision: 0,
        idempotencyKey: "add_compensation_failure_1",
        harness: "opencode",
        displayName: "OpenCode",
        route: { kind: "configurable", providerId: "anthropic", modelId: "claude-sonnet-5" },
        accessSourceId: "matrix_included",
        accountId: null,
      })).rejects.toMatchObject({ code: "runtime_unavailable" });
      expect(warning.mock.calls.flat().join(" ")).not.toContain("rollback failed at");
      expect(warning.mock.calls.flat().join(" ")).not.toContain("/private/provider");
    } finally {
      warning.mockRestore();
    }
  });

  it("returns an idempotent visible Terminal login attempt and keeps secrets outside sync/export", async () => {
    const store = createStore();
    const mutation = {
      type: "start_login" as const,
      expectedRevision: 0,
      idempotencyKey: "login_1",
      harnessInstanceId: "harness_claude_code",
      accountId: null,
      method: "terminal" as const,
    };
    const first = await store.mutate(mutation);
    const retried = await store.mutate(mutation);
    expect(first).toMatchObject({
      kind: "login_attempt",
      attempt: { state: "pending", action: { kind: "open_terminal" } },
    });
    expect(retried).toEqual(first);
    expect(login.startLogin).toHaveBeenCalledOnce();
    expect(first.kind === "login_attempt" && first.attempt.action).toEqual({
      kind: "open_terminal",
      terminalSessionId: "terminal_real_1",
    });

    await store.setAccountSecret("owner_anthropic", "secret-value");
    expect(store.secretsPath.startsWith(homePath)).toBe(false);
    expect((await stat(store.secretsPath)).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(await store.getSnapshot())).not.toContain("secret-value");
  });

  it("does not fabricate login sessions and rejects account/provider mismatches", async () => {
    await expect(createStore({ withLogin: false }).mutate({
      type: "start_login",
      expectedRevision: 0,
      idempotencyKey: "login_unwired_1",
      harnessInstanceId: "harness_claude_code",
      accountId: null,
      method: "terminal",
    })).rejects.toMatchObject({ code: "lifecycle_unavailable" });

    canonical = AiProviderSnapshotV3Schema.parse({
      ...canonical,
      accessSources: [...canonical.accessSources, {
        id: "owner_openai_profile",
        displayName: "OpenAI account",
        fundingKind: "owner_account",
        vendor: "openai",
        accountLabel: "OpenAI",
        eligibleModelIds: ["gpt-5"],
        policyVersion: "policy_1",
        ...ready,
      }],
      accounts: [...canonical.accounts, {
        id: "owner_openai",
        vendor: "openai",
        authMethod: "provider_profile",
        accountLabel: "OpenAI",
        ...ready,
      }],
      instances: [...canonical.instances, {
        id: "kernel_openai",
        driverId: "kernel",
        vendor: "openai",
        accountId: "owner_openai",
        accessSourceId: "owner_openai_profile",
        label: "OpenAI",
        readiness: ready,
        capabilitySnapshot: ["tools", "resume"],
        modelIds: ["gpt-5"],
        defaultModelId: "gpt-5",
        catalogVersion: "catalog_1",
      }],
      models: [...canonical.models, {
        id: "gpt-5",
        vendor: "openai",
        displayName: "GPT-5",
        status: "current",
        capabilities: ["tools", "reasoning"],
        effortControls: ["high"],
        eligibleAccessSourceIds: ["owner_openai_profile"],
        dataPolicies: [{
          accessSourceId: "owner_openai_profile",
          route: "owner_direct",
          disclosureKey: "owner-openai",
        }],
        aliases: [],
        catalogVersion: "catalog_1",
      }],
    });
    await expect(createStore().mutate({
      type: "start_login",
      expectedRevision: 0,
      idempotencyKey: "login_wrong_provider_1",
      harnessInstanceId: "harness_claude_code",
      accountId: "owner_openai",
      method: "terminal",
    })).rejects.toMatchObject({ code: "invalid_route" });
    expect(login.startLogin).not.toHaveBeenCalled();

    login.startLogin = vi.fn(async ({ mutation }) => ({
      id: "attempt_wrong_1",
      harnessInstanceId: "harness_other",
      accountId: mutation.accountId,
      method: mutation.method,
      state: "pending",
      action: { kind: "open_terminal", terminalSessionId: "terminal_wrong_1" },
      expiresAt: new Date(NOW.getTime() + 60_000).toISOString(),
      safeFailure: null,
    }));
    await expect(createStore().mutate({
      type: "start_login",
      expectedRevision: 0,
      idempotencyKey: "login_incoherent_1",
      harnessInstanceId: "harness_claude_code",
      accountId: null,
      method: "terminal",
    })).rejects.toMatchObject({ code: "lifecycle_unavailable" });
  });

  it("recovers a deterministic stale atomic-write temp and validates receipt attempts", async () => {
    const store = createStore();
    const tempPath = join(dirname(store.configurationPath), ".settings.json.tmp");
    await mkdir(dirname(tempPath), { recursive: true });
    await writeFile(tempPath, "stale", { mode: 0o600 });
    await store.mutate({
      type: "set_gateway_budget",
      expectedRevision: 0,
      idempotencyKey: "budget_atomic_1",
      monthlyBudgetMicrousd: 2_000_000,
    });
    await expect(stat(tempPath)).rejects.toMatchObject({ code: "ENOENT" });

    const sentinelPath = join(homePath, "sentinel.txt");
    await writeFile(sentinelPath, "untouched");
    await symlink(sentinelPath, tempPath);
    await expect(store.mutate({
      type: "set_gateway_budget",
      expectedRevision: 1,
      idempotencyKey: "budget_atomic_2",
      monthlyBudgetMicrousd: 3_000_000,
    })).rejects.toMatchObject({ code: "configuration_unavailable" });
    expect(await readlink(tempPath)).toBe(sentinelPath);
    expect(await readFile(sentinelPath, "utf8")).toBe("untouched");
    await unlink(tempPath);

    const persisted = JSON.parse(await readFile(store.configurationPath, "utf8"));
    persisted.receipts[0].attempt = { secret: "must-not-persist" };
    await writeFile(store.configurationPath, JSON.stringify(persisted), { mode: 0o600 });
    await expect(store.getSnapshot()).rejects.toMatchObject({ code: "configuration_unavailable" });
  });

  it("keeps logout distinct and blocks removal until exact dependencies are reassigned", async () => {
    // Keep the selected model eligible for the explicit reassignment target.
    canonical.instances.find(instance => instance.id === "kernel_owner")!.defaultModelId = "claude-sonnet-5";
    const store = createStore({ fundingSummary: authoritativeMatrixFunding() });
    let response = await store.mutate({
      type: "select_account",
      expectedRevision: 0,
      idempotencyKey: "select_owner_1",
      harnessInstanceId: "harness_claude_code",
      accountId: "owner_anthropic",
    });
    await store.setAccountSecret("owner_anthropic", "secret-value");
    response = await store.mutate({
      type: "logout_account",
      expectedRevision: response.snapshot.revision,
      idempotencyKey: "logout_owner_1",
      accountId: "owner_anthropic",
    });
    expect(response.snapshot.accounts).toEqual([
      expect.objectContaining({ id: "owner_anthropic", authState: "unauthenticated" }),
    ]);
    expect(await readFile(store.secretsPath, "utf8")).not.toContain("secret-value");

    await expect(store.mutate({
      type: "remove_account",
      expectedRevision: response.snapshot.revision,
      idempotencyKey: "remove_owner_1",
      accountId: "owner_anthropic",
      dependencyGuard: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 1 },
      confirmation: "remove_account",
    })).rejects.toMatchObject({ code: "account_in_use" });

    response = await store.mutate({
      type: "reassign_account",
      expectedRevision: response.snapshot.revision,
      idempotencyKey: "reassign_owner_1",
      fromAccountId: "owner_anthropic",
      target: { kind: "access_source", accessSourceId: "matrix_included" },
      scope: "all_dependencies",
      dependencyGuard: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 1 },
    });
    expect(dependencies.reassignDependencies).toHaveBeenCalledOnce();

    response = await store.mutate({
      type: "remove_account",
      expectedRevision: response.snapshot.revision,
      idempotencyKey: "remove_owner_2",
      accountId: "owner_anthropic",
      dependencyGuard: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 },
      confirmation: "remove_account",
    });
    expect(response.snapshot.accounts).toEqual([]);
    expect(lifecycle.remove).toHaveBeenCalledWith({
      account: expect.objectContaining({ id: "owner_anthropic", authenticated: false }),
      idempotencyKey: "remove_owner_2",
    });
    expect(dependencies.reassignDependencies).toHaveBeenCalledWith(expect.objectContaining({
      idempotencyKey: "reassign_owner_1",
    }));
  });

  it("recovers an idempotent account removal after owner-config persistence fails", async () => {
    // This recovery case removes an unbound account, independent of defaults.
    canonical.drivers = canonical.drivers.filter(driver => driver.id !== "claude_code");
    const store = createStore();
    await store.getSnapshot();
    const tempPath = join(dirname(store.configurationPath), ".settings.json.tmp");
    const sentinelPath = join(homePath, "remove-sentinel.txt");
    await writeFile(sentinelPath, "untouched");
    await symlink(sentinelPath, tempPath);
    const mutation = {
      type: "remove_account" as const,
      expectedRevision: 0,
      idempotencyKey: "remove_recovery_1",
      accountId: "owner_anthropic",
      dependencyGuard: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 },
      confirmation: "remove_account" as const,
    };
    await expect(store.mutate(mutation)).rejects.toMatchObject({ code: "configuration_unavailable" });
    expect(canonical.accounts).toEqual([
      expect.objectContaining({ id: "owner_anthropic", authMethod: null, state: "setup_required" }),
    ]);
    await unlink(tempPath);

    const response = await store.mutate(mutation);
    expect(response.snapshot.accounts).toEqual([]);
    expect(lifecycle.remove).toHaveBeenNthCalledWith(1, {
      account: expect.objectContaining({ id: "owner_anthropic" }),
      idempotencyKey: "remove_recovery_1",
    });
    expect(lifecycle.remove).toHaveBeenNthCalledWith(2, {
      account: expect.objectContaining({ id: "owner_anthropic" }),
      idempotencyKey: "remove_recovery_1",
    });
  });

  it("fails closed without dependency and lifecycle coordinators and preserves malformed owner files", async () => {
    const store = createStore({ withDependencies: false, withLifecycle: false });
    await expect(store.mutate({
      type: "remove_account",
      expectedRevision: 0,
      idempotencyKey: "remove_unwired_1",
      accountId: "owner_anthropic",
      dependencyGuard: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 },
      confirmation: "remove_account",
    })).rejects.toMatchObject({ code: "dependency_unavailable" });

    await mkdir(dirname(store.configurationPath), { recursive: true });
    await writeFile(store.configurationPath, "{not valid json", { mode: 0o600 });
    await expect(store.getSnapshot()).rejects.toBeInstanceOf(ProviderSettingsStoreError);
    await expect(store.getSnapshot()).rejects.toMatchObject({ code: "configuration_unavailable" });
    expect(await readFile(store.configurationPath, "utf8")).toBe("{not valid json");
  });
});
