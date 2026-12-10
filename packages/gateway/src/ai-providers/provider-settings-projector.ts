import { boundProviderSettingsModels, retainFailedCatalogRoutes } from "./provider-settings-model-catalog.js";
import { projectManagedCreditUsage } from "./provider-managed-credit-usage.js";
import { nativeAccountLegacyPrincipalFingerprint, nativeAccountPrincipalFingerprint } from "./native-account-metadata-binding.js";
import { readLifecycleAccountDependencies } from "./provider-lifecycle-account-dependencies.js";
import { projectClaudeNativeAccount } from "./claude-native-account-projection.js";
import type { ClaudeNativeAccountMetadata } from "./claude-native-account-metadata.js";
import { projectMatrixModelInventory } from "./provider-matrix-model-inventory.js";
import type { CodexNativeAccountMetadata } from "./codex-native-account-metadata.js";
import { projectHermesNativeRouteObservation } from "./hermes-native-route-observation.js";
import { projectMissingCredentialAuth } from "./provider-missing-credential-auth.js";
import { qualifyGeneratedNativeSource } from "./provider-generated-native-route.js";
import {
  ProviderSettingsSnapshotSchema,
  isEffectiveBedrockModel,
  isLocallyObservedNativeHarnessRoute,
  isLocallyObservedPiOwnerKeyRoute,
  type AiProviderReadiness,
  type AiProviderSnapshotV3,
  type FundedAiEffectivePolicy,
  type FundedAiFundingSummary,
  type FundedAiChatAvailability,
  type ProviderAccount,
  type ProviderAccessSource,
  type ProviderDependencyCounts,
  type ProviderHarnessInstance,
  type ProviderHarnessKind,
  type ProviderHarnessCatalogEntry,
  type ProviderLoginMethod,
  type ProviderSettingsSupportedAction,
  type ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import type { HarnessConfiguration, ProviderSettingsConfiguration } from "./provider-settings-persistence.js";
import { savedCodexConsentMatches, type CodexConsentAlias } from "../coding-agents/codex-consent-alias.mjs";
import { resolveProviderSettingsDriverId } from "./provider-settings-driver-id.js";
import type { GenericHarnessModelCatalog } from "./generic-harness-model-catalog.js";

export interface ProviderSettingsDependencyReader {
  getAccountDependencies(input: {
    accountId: string;
    harnessInstanceIds: string[];
  }): Promise<ProviderDependencyCounts>;
}

function authState(readiness: AiProviderReadiness): ProviderHarnessInstance["authState"] {
  if (readiness.state === "ready") return "authenticated";
  if (readiness.state === "expired") return "expired";
  if (readiness.state === "invalid") return "failed";
  if (["setup_required", "auth_required", "disabled"].includes(readiness.state)) return "unauthenticated";
  return "unknown";
}

function connectivity(readiness: AiProviderReadiness): ProviderHarnessInstance["connectivity"] {
  if (readiness.state === "ready") return "online";
  if (readiness.state === "stale") return "degraded";
  if (readiness.state === "unavailable" || readiness.state === "disabled") return "offline";
  return "unknown";
}

function isFreshReady(readiness: AiProviderReadiness, now: Date): boolean {
  const checkedAt = Date.parse(readiness.checkedAt ?? "");
  const staleAfter = Date.parse(readiness.staleAfter ?? "");
  return readiness.state === "ready"
    && Number.isFinite(checkedAt) && checkedAt <= now.getTime()
    && Number.isFinite(staleAfter) && staleAfter > now.getTime();
}

function isAuthenticatedProviderReady(readiness: AiProviderReadiness, now: Date): boolean {
  if (readiness.state !== "ready") return false;
  const checkedAt = readiness.checkedAt === null ? null : Date.parse(readiness.checkedAt);
  const staleAfter = readiness.staleAfter === null ? null : Date.parse(readiness.staleAfter);
  return (checkedAt === null || Number.isFinite(checkedAt) && checkedAt <= now.getTime())
    && (staleAfter === null || Number.isFinite(staleAfter) && staleAfter > now.getTime());
}

function isAuthoritativeFundedPolicy(
  policy: FundedAiEffectivePolicy | undefined,
  authoritative: boolean,
  now: Date,
): policy is FundedAiEffectivePolicy {
  if (!authoritative || policy?.enabled !== true) return false;
  const checkedAt = Date.parse(policy.checkedAt);
  const staleAfter = Date.parse(policy.staleAfter);
  return Number.isFinite(checkedAt) && checkedAt <= now.getTime()
    && Number.isFinite(staleAfter) && staleAfter > now.getTime();
}

function defaultLoginMethods(kind: ProviderHarnessKind) {
  return kind === "codex"
    ? ["terminal", "oauth", "api_key"] as const
    : ["terminal", "api_key"] as const;
}

function selectedCanonicalSources(
  canonical: AiProviderSnapshotV3,
  config: ProviderSettingsConfiguration,
) {
  const sourceByAccount = new Map<string, string>();
  for (const account of canonical.accounts) {
    const stored = config.accountProfiles.find((profile) => profile.id === account.id);
    if (account.authMethod === null && !stored) continue;
    const instance = canonical.instances.find((candidate) => {
      if (candidate.accountId !== account.id) return false;
      const source = canonical.accessSources.find((value) => value.id === candidate.accessSourceId);
      return account.authMethod === "api_key" || stored?.authMethod === "api_key"
        ? source?.fundingKind === "owner_api_key"
        : source?.fundingKind === "owner_account";
    });
    const accessSourceId = instance?.accessSourceId ?? stored?.accessSourceId;
    if (accessSourceId) sourceByAccount.set(account.id, accessSourceId);
  }
  const sourceIds = new Set([
    ...canonical.accessSources
      .filter((source) => source.fundingKind === "matrix_included" || source.fundingKind === "matrix_addon")
      .map((source) => source.id),
    ...sourceByAccount.values(),
  ]);
  return { sourceByAccount, sourceIds };
}

function unavailableOwnerUsageReason(state: AiProviderReadiness["state"]):
  "provider_does_not_report" | "not_authenticated" | "unknown" {
  if (state === "ready") return "provider_does_not_report";
  if (state === "auth_required" || state === "invalid" || state === "expired") {
    return "not_authenticated";
  }
  // A missing usage reader does not turn an unknown or failed readiness check
  // into evidence that the owner is signed out.
  return "unknown";
}

function projectAccessSources(
  canonical: AiProviderSnapshotV3,
  config: ProviderSettingsConfiguration,
  fundingSummary?: FundedAiFundingSummary,
  fundedPolicy?: FundedAiEffectivePolicy,
  fundedPolicyAuthoritative = false,
  now = new Date(),
  chatAvailability?: FundedAiChatAvailability,
) {
  const { sourceByAccount, sourceIds } = selectedCanonicalSources(canonical, config);
  const accountBySource = new Map([...sourceByAccount].map(([accountId, sourceId]) => [sourceId, accountId]));
  const observedUntil = new Date(Date.parse(canonical.refreshedAt) + 30_000).toISOString();
  const piInstalled = canonical.drivers.some(driver => driver.id === "pi" && driver.installState === "installed");
  const sources = canonical.accessSources.filter((source) => sourceIds.has(source.id)).map((source) => {
    const matrix = source.fundingKind === "matrix_included" || source.fundingKind === "matrix_addon";
    // Platform policy replaces the bundled Matrix allowlist. The canonical
    // catalog still bounds projection to runnable models assigned to this
    // exact access source; vendor membership alone is not route eligibility.
    const availableModelIds = matrix
      ? fundedPolicyAuthoritative ? new Set(canonical.models
        .filter((model) => model.vendor === source.vendor
          && model.status !== "retired" && model.status !== "unavailable"
          && source.eligibleModelIds.includes(model.id)
          && model.eligibleAccessSourceIds.includes(source.id))
        .map((model) => model.id)) : new Set<string>()
      : null;
    const fundedModelIds = availableModelIds
      ? (fundedPolicy?.allowedModelIds ?? []).flatMap((policyModelId) => {
        if (availableModelIds.has(policyModelId)) return [policyModelId];
        const vendorPrefix = `${source.vendor}/`;
        const canonicalModelId = policyModelId.startsWith(vendorPrefix)
          ? policyModelId.slice(vendorPrefix.length)
          : null;
        return canonicalModelId && availableModelIds.has(canonicalModelId)
          ? [canonicalModelId]
          : [];
      })
      : null;
    const savedPiKey = piInstalled && source.id === "owner_anthropic_key" && source.fundingKind === "owner_api_key"
      && source.state === "unknown" && source.credentialGeneration && accountBySource.get(source.id) === "owner_anthropic";
    const localObservation = savedPiKey
      ? { state: "present_unverified" as const, checkedAt: canonical.refreshedAt, staleAfter: observedUntil }
      : source.localObservation;
    return {
      id: source.id,
      kind: matrix ? "matrix_gateway" as const : "provider_account" as const,
      fundingKind: source.fundingKind,
      providerId: source.vendor,
      accountId: accountBySource.get(source.id) ?? null,
      displayName: source.displayName,
      ...(localObservation ? { localObservation } : {}),
      readiness: {
        state: source.state,
        checkedAt: source.checkedAt,
        staleAfter: source.staleAfter,
        action: source.action,
        safeReason: source.safeReason,
      },
      eligibleModelIds: fundedModelIds
        ? [...new Set(fundedModelIds)]
        : [...source.eligibleModelIds],
      usage: matrix && fundingSummary ? projectManagedCreditUsage(fundingSummary, chatAvailability, now) : {
        kind: "unavailable" as const,
        authority: "unavailable" as const,
        state: "unavailable" as const,
        scope: matrix ? "owner_entitlement" as const : "account" as const,
        reason: matrix ? "ledger_not_available" as const
          : unavailableOwnerUsageReason(source.state),
        asOf: null,
      },
    };
  });
  return { sources, sourceByAccount };
}

async function projectAccounts(input: {
  canonical: AiProviderSnapshotV3;
  config: ProviderSettingsConfiguration;
  sourceByAccount: Map<string, string>;
  sourceIds: Set<string>;
  dependencies?: ProviderSettingsDependencyReader;
}): Promise<ProviderAccount[]> {
  const accounts = await Promise.all(input.canonical.accounts.map(async (account): Promise<ProviderAccount | null> => {
    const accessSourceId = input.sourceByAccount.get(account.id);
    const stored = input.config.accountProfiles.find((profile) => profile.id === account.id);
    if (!accessSourceId || !input.sourceIds.has(accessSourceId) || (account.authMethod === null && !stored)) return null;
    const dependencies = await readLifecycleAccountDependencies({ accountId: account.id, config: input.config, reader: input.dependencies });
    return {
      id: account.id,
      providerId: account.vendor,
      displayName: account.accountLabel ?? stored?.displayName ?? `${account.vendor} account`,
      authMethod: account.authMethod === "provider_profile" ? "terminal"
        : account.authMethod === "oauth_pkce" ? "oauth"
          : account.authMethod === "api_key" ? "api_key" : stored!.authMethod,
      authState: authState(account),
      lastCheckedAt: account.checkedAt,
      accessSourceId,
      dependencies,
    };
  }));
  return accounts.filter((account): account is ProviderAccount => account !== null);
}

function projectHarness(input: {
  nativeAuthenticatedAccountId?: string;
  claudeAuthenticatedAccountId?: string;
  stored: HarnessConfiguration;
  canonical: AiProviderSnapshotV3;
  modelProviders: ProviderSettingsSnapshot["modelProviders"];
  accounts: ProviderAccount[];
  sources: ProviderAccessSource[];
  allowedGatewayModels: ReadonlySet<string>;
  catalogUnavailable: boolean;
  now: Date;
  loginMethods?: (harness: HarnessConfiguration) => readonly ProviderLoginMethod[];
}): ProviderHarnessInstance | null {
  const modelProvider = input.modelProviders.find((candidate) => candidate.id === input.stored.route.providerId);
  const model = modelProvider?.models.find((candidate) => candidate.id === input.stored.route.modelId);
  const routeAvailable = model?.enabled === true;
  const driverId = resolveProviderSettingsDriverId({
    driverId: input.stored.driverId,
    harness: input.stored.harness,
    canonical: input.canonical,
  });
  const driver = input.canonical.drivers.find((candidate) => candidate.id === driverId);
  const source = input.stored.accessSourceId === null
    ? undefined
    : input.sources.find((candidate) => candidate.id === input.stored.accessSourceId);
  // Keep historical saved intent, but never project Matrix funding as native
  // Claude authentication or execution authority.
  const forbiddenNativeMatrix = input.stored.harness === "claude" && source?.kind === "matrix_gateway";
  const unsupportedBedrockRoute = (input.stored.harness === "pi" || input.stored.harness === "opencode")
    && source !== undefined && isEffectiveBedrockModel(input.canonical, source.id, input.stored.route.modelId);
  const sourceEligible = !forbiddenNativeMatrix && !unsupportedBedrockRoute && source?.providerId === input.stored.route.providerId
    && source.eligibleModelIds.includes(input.stored.route.modelId)
    && (source.kind !== "harness_profile" || source.harness === input.stored.harness)
    && (source.kind !== "matrix_gateway" || input.allowedGatewayModels.has(input.stored.route.modelId));
  const generatedNative = input.stored.enablementOrigin === "generated_default"
    && (input.stored.harness === "pi" || input.stored.harness === "opencode"
      || (input.stored.harness === "hermes" && source?.kind === "harness_profile"));
  const managedCatalogRoute = source?.kind === "matrix_gateway"
    && source.providerId === input.stored.route.providerId && !generatedNative;
  const routeCatalogUnavailable = !routeAvailable || unsupportedBedrockRoute
    || (input.catalogUnavailable && !managedCatalogRoute);
  const nativeCredentialRoute = input.stored.harness === "pi" || input.stored.harness === "opencode"
    || (input.stored.harness === "hermes" && source?.kind === "harness_profile");
  const routeSourceEligible = sourceEligible === true && !routeCatalogUnavailable
    && (source.kind === "matrix_gateway"
      ? isFreshReady(source.readiness, input.now)
      : !nativeCredentialRoute || isAuthenticatedProviderReady(source.readiness, input.now)
        || isLocallyObservedNativeHarnessRoute(input.stored, source, input.now)
        || isLocallyObservedPiOwnerKeyRoute(input.stored, source, input.now));
  const executionRouteAvailable = source?.kind === "matrix_gateway" || nativeCredentialRoute
    ? routeSourceEligible
    : !routeCatalogUnavailable;
  const selectedAccountId = routeSourceEligible && source?.kind === "provider_account"
    && source.accountId && input.accounts.some((account) => account.id === source.accountId)
    ? source.accountId : null;
  const readiness = source && !forbiddenNativeMatrix && !routeCatalogUnavailable
    && (source.kind === "matrix_gateway" || sourceEligible)
    ? source.readiness
    : {
    state: routeCatalogUnavailable ? "unavailable" as const : "unknown" as const,
    checkedAt: null,
    staleAfter: null,
    action: "retry" as const,
    safeReason: routeCatalogUnavailable ? "provider_unavailable" as const : "unknown" as const,
  };
  // Native profiles and Matrix sources cannot inherit provider accounts. A
  // present provider-account source keeps its binding and dependencies; absent
  // Pi/OpenCode sources cannot establish an account identity.
  const accounts = source?.kind === "harness_profile"
    || (nativeCredentialRoute && source?.kind !== "provider_account") ? []
    : input.accounts.filter((account) => account.providerId === input.stored.route.providerId);
  const nativeCredentialAuthenticated = input.nativeAuthenticatedAccountId !== undefined
    && input.stored.harness === "codex" && driverId === "codex" && driver?.installState === "installed"
    && routeSourceEligible && source?.id === "owner_openai_profile" && source.kind === "provider_account"
    && source.accountId === input.nativeAuthenticatedAccountId
    && input.stored.selectedAccountId === input.nativeAuthenticatedAccountId;
  const claudeCredentialAuthenticated = input.claudeAuthenticatedAccountId !== undefined
    && input.stored.harness === "claude" && driverId === "claude_code" && driver?.installState === "installed"
    && routeSourceEligible && source?.id === "owner_claude_profile" && source.kind === "provider_account"
    && source.accountId === input.claudeAuthenticatedAccountId
    && input.stored.selectedAccountId === input.claudeAuthenticatedAccountId;
  // The owner's explicitly selected, saved Anthropic key is a connection for
  // fixed Claude, under the same strict binding Chat uses to launch with it.
  const claudeKeyAuthenticated = input.stored.harness === "claude" && driverId === "claude_code"
    && driver?.installState === "installed" && routeSourceEligible
    && source?.id === "owner_anthropic_key" && source.kind === "provider_account" && source.fundingKind === "owner_api_key"
    && source.accountId !== null && input.stored.selectedAccountId === source.accountId
    && ["ready", "unknown", "stale"].includes(source.readiness.state)
    && input.accounts.some(account => account.id === source.accountId && account.providerId === "anthropic"
      && account.authMethod === "api_key" && account.accessSourceId === source.id);
  const codexNativeAccount = source?.kind === "provider_account" && source.accountId
    ? input.accounts.find((account) => account.id === source.accountId)
    : undefined;
  const codexNativeOwnerRoute = input.stored.harness === "codex" && driverId === "codex"
    && source?.id === "owner_openai_profile" && source.kind === "provider_account"
    && source.fundingKind === "owner_account" && codexNativeAccount?.authMethod === "terminal";
  // A discovered terminal login is not execution authority. Keep the route
  // closed until the projected native identity matches the saved account and
  // its explicit consent is current.
  const codexNativeOwnerRouteRunnable = !codexNativeOwnerRoute
    || (nativeCredentialAuthenticated && source.readiness.state === "ready");
  const visibleMethods = input.loginMethods === undefined
    ? defaultLoginMethods(input.stored.harness)
    : input.loginMethods(input.stored);
  return {
    id: input.stored.id,
    harness: input.stored.harness,
    displayName: input.stored.displayName,
    accentColor: input.stored.accentColor,
    enabled: Boolean(executionRouteAvailable
      && codexNativeOwnerRouteRunnable
      && input.stored.enabled && driver?.installState === "installed"),
    configuredEnabled: generatedNative ? true : input.stored.enabled,
    configuredAccessSourceId: input.stored.accessSourceId,
    ...(input.stored.enablementOrigin ? { enablementOrigin: input.stored.enablementOrigin } : {}),
    version: null,
    installState: driver?.installState ?? "missing",
    ...projectHermesNativeRouteObservation({ driver, stored: input.stored, source, accounts: input.accounts, now: input.now }),
    authState: nativeCredentialAuthenticated || claudeCredentialAuthenticated || claudeKeyAuthenticated ? "authenticated"
      : projectMissingCredentialAuth({ canonical: input.canonical, stored: input.stored, source, driver, now: input.now }) ?? authState(readiness),
    loginMethods: [...visibleMethods],
    recommendedLoginMethod: visibleMethods[0] ?? null,
    connectivity: connectivity(readiness),
    accountIds: accounts.map((account) => account.id),
    selectedAccountId,
    accessSourceId: routeSourceEligible ? source!.id : null,
    route: input.stored.route,
    routeAvailability: routeCatalogUnavailable ? "catalog_unavailable" : "available",
    activeChatCount: selectedAccountId
      ? accounts.find((account) => account.id === selectedAccountId)!.dependencies.activeChatCount
      : 0,
  };
}

/** Brand spelling for a model vendor id; unknown ids fall back to a capitalised id. */
const MODEL_VENDOR_NAMES: Readonly<Record<string, string>> = {
  alibaba: "Alibaba", amazon: "Amazon", anthropic: "Anthropic", cloudflare: "Cloudflare Workers AI", deepseek: "DeepSeek",
  google: "Google", meta: "Meta", mistral: "Mistral", moonshotai: "Moonshot AI", openai: "OpenAI", opencode: "OpenCode",
  openrouter: "OpenRouter", xai: "xAI", zai: "Z.ai",
};

function modelVendorName(id: string): string {
  return MODEL_VENDOR_NAMES[id] ?? id.slice(0, 1).toUpperCase() + id.slice(1);
}

export async function projectProviderSettings(input: {
  claudeNativeAccountMetadata?: ClaudeNativeAccountMetadata | null;
  codexNativeAccountMetadata?: CodexNativeAccountMetadata | null;
  /** Same-account upgrade alias for legacy token-bound consent (ENG-523). */
  codexConsentAlias?: CodexConsentAlias | null;
  hermesNativeAccountMetadata?: CodexNativeAccountMetadata | null;
  canonical: AiProviderSnapshotV3;
  config: ProviderSettingsConfiguration;
  now: Date;
  dependencies?: ProviderSettingsDependencyReader;
  supportedActions: ProviderSettingsSupportedAction[];
  fundingSummary?: FundedAiFundingSummary;
  chatAvailability?: FundedAiChatAvailability;
  fundedPolicy?: FundedAiEffectivePolicy;
  fundedPolicyAuthoritative?: boolean;
  genericModelCatalog?: GenericHarnessModelCatalog;
  configurationHarnessKinds?: ProviderHarnessKind[];
  loginMethods?: (harness: HarnessConfiguration) => readonly ProviderLoginMethod[];
}): Promise<ProviderSettingsSnapshot> {
  const fundedPolicyAuthoritative = isAuthoritativeFundedPolicy(
    input.fundedPolicy,
    input.fundedPolicyAuthoritative === true,
    input.now,
  );
  const supportedActions = input.fundingSummary?.topUpEnabled === true
    && !input.supportedActions.includes("add_credit")
    ? [...input.supportedActions, "add_credit" as const]
    : input.supportedActions;
  const projected = projectAccessSources(
    input.canonical,
    input.config,
    input.fundingSummary,
    input.fundedPolicy,
    fundedPolicyAuthoritative,
    input.now,
    input.chatAvailability,
  );
  const generatedSourceIds = new Set(input.config.harnesses.filter((harness) => harness.enablementOrigin === "generated_default")
    .flatMap((harness) => harness.accessSourceId ? [harness.accessSourceId] : []));
  let sources: ProviderAccessSource[] = [
    ...projected.sources,
    ...(input.genericModelCatalog?.accessSources ?? []).filter((source) =>
      !projected.sources.some((candidate) => candidate.id === source.id))
      .map((source) => ({ ...qualifyGeneratedNativeSource(source, input.canonical, generatedSourceIds) })),
  ];
  const sourceByAccount = projected.sourceByAccount;
  const accounts = await projectAccounts({
    canonical: input.canonical,
    config: input.config,
    sourceByAccount,
    sourceIds: new Set(sources.map((source) => source.id)),
    dependencies: input.dependencies,
  });
  const claudeAuthenticatedAccountId = projectClaudeNativeAccount({ canonical: input.canonical, accounts, sources, metadata: input.claudeNativeAccountMetadata, now: input.now });
  const metadata = input.codexNativeAccountMetadata;
  const nativeSource = sources.find(source => source.id === "owner_openai_profile");
  const nativeAccount = accounts.find(account => account.accessSourceId === "owner_openai_profile");
  const metadataFresh = metadata && Date.parse(metadata.checkedAt) <= input.now.getTime()
    && Date.parse(metadata.staleAfter) > input.now.getTime();
  const methodMatches = metadata?.authMethod === "api_key"
    ? nativeSource?.fundingKind === "owner_api_key" || nativeSource?.fundingKind === "owner_account"
    : nativeSource?.fundingKind === "owner_account";
  let nativeAuthenticatedAccountId: string | undefined;
  const installedCodex = input.canonical.drivers.some(driver => driver.id === "codex" && driver.installState === "installed");
  const exactNativeAccount = nativeSource?.kind === "provider_account" && nativeSource.providerId === "openai"
    && nativeAccount?.providerId === "openai" && nativeSource.accountId === nativeAccount.id
    && input.canonical.instances.some(instance => instance.driverId === "codex"
      && instance.vendor === nativeSource.providerId && instance.accessSourceId === nativeSource.id
      && instance.accountId === nativeAccount.id);
  if (metadataFresh && methodMatches && installedCodex && exactNativeAccount && nativeSource && nativeAccount) {
    if (metadata.authMethod === "terminal") nativeAuthenticatedAccountId = nativeAccount.id;
    nativeAccount.displayName = metadata.accountLabel;
    if (metadata.authMethod === "api_key") {
      nativeAccount.authMethod = "api_key";
      nativeSource.fundingKind = "owner_api_key";
      delete nativeAccount.connectionDetails;
    } else if (metadata.connectionDetails) nativeAccount.connectionDetails = metadata.connectionDetails;
    if (metadata.authMethod === "terminal") {
      nativeAccount.authMethod = "terminal";
      nativeAccount.authState = "authenticated";
      nativeAccount.lastCheckedAt = metadata.checkedAt;
    }
    if (metadata.authMethod === "terminal" && metadata.usage) nativeSource.usage = metadata.usage;
  }
  if (nativeAuthenticatedAccountId && nativeSource?.kind === "provider_account" && nativeSource.fundingKind === "owner_account") {
    const saved = input.config.harnesses.find(row => row.harness === "codex" && row.accessSourceId === nativeSource.id);
    const fingerprint = metadataFresh && metadata?.authMethod === "terminal" ? nativeAccountPrincipalFingerprint(metadata) : null;
    const missingConsent = !saved?.nativeAccountGeneration || saved.nativeAccountConsentRevision === undefined;
    const changedPrincipal = fingerprint !== null && !savedCodexConsentMatches(saved?.nativeAccountGeneration, fingerprint, input.codexConsentAlias,
      metadata ? nativeAccountLegacyPrincipalFingerprint(metadata) : null);
    if (missingConsent || changedPrincipal) {
      nativeSource.readiness = { state: "auth_required", action: "connect", safeReason: "auth", checkedAt: metadata?.checkedAt ?? null, staleAfter: metadata?.staleAfter ?? null };
    } else if (fingerprint !== null && nativeAuthenticatedAccountId) {
      nativeSource.readiness = { state: "ready", action: "none", safeReason: null, checkedAt: metadata!.checkedAt, staleAfter: metadata!.staleAfter };
    }
  }
  const hermesMetadata = input.hermesNativeAccountMetadata;
  const hermesSource = sources.find(source => source.kind === "harness_profile" && source.harness === "hermes" && source.providerId === "openai-codex");
  const activeHermesProvider = input.canonical.drivers.find(driver => driver.id === "hermes")?.nativeRouteObservation?.providerId;
  if (activeHermesProvider === "openai-codex" && hermesMetadata?.authMethod === "terminal" && hermesSource
    && hermesSource.localObservation?.state === "present_unverified"
    && Date.parse(hermesMetadata.checkedAt) <= input.now.getTime()
    && Date.parse(hermesMetadata.staleAfter) > input.now.getTime()) {
    hermesSource.displayName = hermesMetadata.accountLabel;
    if (hermesMetadata.usage) hermesSource.usage = hermesMetadata.usage;
  }
  const modelsByVendor = new Map<string, typeof input.canonical.models>();
  for (const model of input.canonical.models) {
    modelsByVendor.set(model.vendor, [...(modelsByVendor.get(model.vendor) ?? []), model]);
  }
  let modelProviders: ProviderSettingsSnapshot["modelProviders"] = [...modelsByVendor].map(([id, models]) => ({
    id,
    displayName: modelVendorName(id),
    models: models.map((model) => ({
      id: model.id,
      displayName: model.displayName,
      enabled: model.status !== "retired" && model.status !== "unavailable",
      capabilities: [...model.capabilities],
    })),
  }));
  const canonicalProviderIds = new Set(modelProviders.map((provider) => provider.id));
  for (const discovered of input.genericModelCatalog?.providers ?? []) {
    const existing = modelProviders.find((provider) => provider.id === discovered.id);
    if (!existing) {
      modelProviders.push({
        ...discovered,
        models: discovered.models.map(({ id, displayName, enabled }) => ({ id, displayName, enabled })),
      });
      continue;
    }
    for (const model of discovered.models) {
      if (!existing.models.some((candidate) => candidate.id === model.id)) {
        existing.models.push({ id: model.id, displayName: model.displayName, enabled: model.enabled });
      }
    }
  }
  const failedCatalogs = new Set<ProviderHarnessKind>(input.genericModelCatalog?.failures ?? []);
  retainFailedCatalogRoutes({
    modelProviders,
    sources,
    config: input.config,
    failures: failedCatalogs,
    canonicalProviderIds,
  });
  ({ modelProviders, sources } = boundProviderSettingsModels({ modelProviders, sources,
    canonical: input.canonical, config: input.config, nativeDefaults: input.genericModelCatalog?.nativeDefaults }));
  modelProviders.sort((left, right) => left.displayName.localeCompare(right.displayName));
  const gatewayPolicy = input.config.gatewayPolicy
    && sources.some((source) => source.id === input.config.gatewayPolicy?.accessSourceId && source.kind === "matrix_gateway")
    ? {
        ...input.config.gatewayPolicy,
        allowedModelIds: fundedPolicyAuthoritative
          ? [...new Set(sources.filter((source) => source.kind === "matrix_gateway").flatMap((source) => source.eligibleModelIds))]
          : [],
        monthlyBudgetMicrousd: fundedPolicyAuthoritative
          ? input.fundingSummary?.monthlyBudgetMicrousd ?? null
          : null,
        // Only the machine-authenticated platform funding response can enable
        // purchase. Owner-controlled provider JSON remains incapable of doing so.
        topUpEnabled: input.fundingSummary?.topUpEnabled === true,
      } : null;
  const allowedGatewayModels = new Set(gatewayPolicy?.allowedModelIds ?? []);
  const harnessCatalog = projectHarnessCatalog(
    input.canonical,
    input.configurationHarnessKinds ?? [],
  );
  const harnesses = input.config.harnesses.flatMap((stored) => {
    const harness = projectHarness({
      nativeAuthenticatedAccountId,
      claudeAuthenticatedAccountId,
      stored,
      canonical: input.canonical,
      modelProviders,
      accounts,
      sources,
      allowedGatewayModels,
      catalogUnavailable: failedCatalogs.has(stored.harness),
      now: input.now,
      loginMethods: input.loginMethods,
    });
    return harness ? [harness] : [];
  });
  return ProviderSettingsSnapshotSchema.parse({
    contractVersion: 1,
    ...(input.canonical.matrixOpenAiConnection ? { matrixOpenAiConnection: input.canonical.matrixOpenAiConnection } : {}),
    ...(input.canonical.matrixAnthropicConnection ? { matrixAnthropicConnection: input.canonical.matrixAnthropicConnection } : {}),
    projectionOf: {
      contract: "AiProviderSnapshotV3",
      contractVersion: 3,
      revision: input.canonical.revision,
    },
    revision: input.config.revision,
    refreshedAt: input.now.toISOString(),
    access: supportedActions.length > 0
      ? { mode: "writable" }
      : { mode: "read_only", reason: "runtime_unavailable" },
    supportedActions,
    configurationHarnessKinds: input.configurationHarnessKinds ?? [],
    harnessCatalog,
    modelProviders,
    matrixModelInventory: projectMatrixModelInventory(input.canonical, fundedPolicyAuthoritative ? input.fundedPolicy : undefined),
    accessSources: sources,
    accounts,
    harnesses,
    gatewayPolicy,
    ...(input.canonical.upstreamPreference ? { upstreamPreference: input.canonical.upstreamPreference } : {}),
  });
}

export const GENERIC_HARNESS_CATALOG = [
  { harness: "hermes", displayName: "Hermes", system: true },
  { harness: "openclaw", displayName: "OpenClaw", system: true },
  { harness: "pi", displayName: "Pi", system: false },
  { harness: "opencode", displayName: "OpenCode", system: false },
] as const;

type GenericHarnessCatalogDefinition = (typeof GENERIC_HARNESS_CATALOG)[number];
type CanonicalDriver = AiProviderSnapshotV3["drivers"][number];

function catalogDriverRunnable(
  catalog: GenericHarnessCatalogDefinition,
  driver: CanonicalDriver | undefined,
): boolean {
  if (!driver || driver.installState !== "installed") return false;
  // Pi and OpenCode receive credentials from the access source selected while
  // adding the harness. Their installation probe intentionally cannot prove
  // that future route credential, so a registered direct adapter reports
  // unknown health until the first configured run. Match the runtime
  // coordinator's admission rule here instead of creating a setup deadlock.
  if (!catalog.system) return driver.health !== "unavailable" && driver.health !== "stopped";
  return driver.health === "ready" || driver.health === "degraded"
    || (driver.health === "stopped" && driver.setupActions.length === 0);
}

function catalogSafeReason(
  driver: CanonicalDriver | undefined,
): Exclude<ProviderHarnessCatalogEntry["safeReason"], null> {
  if (!driver || driver.installState === "missing") return "not_installed";
  if (driver.installState === "installing") return "installing";
  if (driver.installState === "failed") return "install_failed";
  if (driver.installState === "unknown") return "install_state_unknown";
  if (driver.health === "unavailable" || driver.health === "unknown") return "runtime_unavailable";
  return "setup_required";
}

function projectHarnessCatalog(
  canonical: AiProviderSnapshotV3,
  supportedKinds: readonly ProviderHarnessKind[],
): ProviderHarnessCatalogEntry[] {
  const supported = new Set(supportedKinds);
  return GENERIC_HARNESS_CATALOG.map((catalog): ProviderHarnessCatalogEntry => {
    const driver = canonical.drivers.find((candidate) => candidate.id === catalog.harness);
    const installState = driver?.installState ?? "missing";
    if (!supported.has(catalog.harness)) {
      return {
        harness: catalog.harness,
        displayName: driver?.displayName ?? catalog.displayName,
        installState,
        available: false,
        runnable: false,
        setupAction: "none",
        safeReason: "runtime_not_supported",
      };
    }

    if (catalogDriverRunnable(catalog, driver)) {
      return {
        harness: catalog.harness,
        displayName: driver!.displayName,
        installState,
        available: true,
        runnable: true,
        setupAction: "none",
        safeReason: null,
      };
    }

    const setupAction = driver?.setupActions[0]
      ?? (installState === "missing" ? "install" : "retry");
    return {
      harness: catalog.harness,
      displayName: driver?.displayName ?? catalog.displayName,
      installState,
      available: true,
      runnable: false,
      setupAction,
      safeReason: catalogSafeReason(driver),
    };
  });
}
