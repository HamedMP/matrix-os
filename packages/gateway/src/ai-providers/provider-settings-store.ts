import {
  nativeLoginProofsCurrent, nativeLoginSettled, planNativeLoginAdoption, previewNativeLoginAdoption,
  type NativeLoginAdoptionReceiptRequest, type NativeLoginAdoptionStore, type NativeLoginObservation,
} from "./native-login-adoption.js";
import { settingsDiscoveryPreview } from "./settings-discovery-preview.js";
import { shouldDiscoverOpenCodeForMutation } from "./opencode-discovery-policy.js";
import { timeSettingsStage } from "./settings-timing.js";
import { createSettingsAllowanceObservations } from "./settings-allowance-observations.js";
import { readCollaborationNativeAccounts, qualifyNativeCodexCollaborationRoute, qualifyNativeClaudeCollaborationRoute } from "./collaboration-native-accounts.js";
import { timeChatSendStage } from "../chat/send-timing.js";
import { markCodexCatalogObservation } from "./codex-native-observation.js";
import { createCodexNativeConnectionRecovery } from "./codex-native-connection-recovery.js";
import { readManagedCreditObservation } from "./provider-managed-credit-observation.js";
import { assertCodexNativeLoginSelection } from "./codex-native-login-completion.js";
import { readLifecycleAccountDependencies } from "./provider-lifecycle-account-dependencies.js";
import { assertClaudeNativeLoginSelection } from "./claude-native-login-completion.js";
import { assertClaudeKeyConnectionSelection } from "./claude-key-connection-completion.js";
import { readVerifiedClaudeNativeSignedOut, type ClaudeNativeSignedOut } from "./claude-native-signed-out.js";
import type { ClaudeNativeAccountMetadata, ClaudeNativeAccountMetadataReader } from "./claude-native-account-metadata.js";
import { renewProviderSettingsNativeObservation } from "./provider-settings-native-renewal.js";
import { nativeAccountLegacyPrincipalFingerprint, nativeAccountPrincipalFingerprint, sameBoundNativeAccountPrincipal, verifyNativeAccountMetadata, type NativeAccountCompletionProof } from "./native-account-metadata-binding.js";
import { readCodexConsentAlias, savedCodexConsentMatches, type CodexConsentAlias } from "../coding-agents/codex-consent-alias.mjs";
import { upgradeCodexConsentAlias } from "./codex-consent-upgrade.js";
import type { CodexNativeAccountMetadata, CodexNativeAccountMetadataReader, CodexNativeObservationState } from "./codex-native-account-metadata.js";
import type { ProviderSnapshotReadOptions } from "./snapshot-read-options.js";
import { savedCollaborationRoute } from "./collaboration-provider-route.js";
import { createProviderRuntimeRecoveryReader } from "./provider-runtime-recovery-reader.js";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import {
  AiProviderSnapshotV3Schema,
  FUNDED_AI_READINESS_TIMEOUTS,
  isEffectiveBedrockModel,
  ProviderConnectionAttemptSchema,
  ProviderSettingsMutationResponseSchema,
  ProviderSettingsMutationSchema,
  type AiProviderSnapshotV3,
  type ProviderManagedCreditObservation,
  type ProviderConnectionAttempt,
  type ProviderDependencyCounts,
  type ProviderSettingsMutation,
  type ProviderSettingsMutationResponse,
  type ProviderSettingsSnapshot,
  type ProviderSettingsSupportedAction,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import {
  MAX_PROVIDER_SETTINGS_RECEIPTS,
  ProviderSettingsConfigurationSchema,
  readProviderSecrets,
  readProviderSettingsConfiguration,
  readSavedProviderSettingsConfiguration,
  initialProviderSettingsConfiguration,
  writeProviderJsonAtomic,
  type ProviderSettingsConfiguration,
} from "./provider-settings-persistence.js";
import { ProviderSettingsStoreError } from "./provider-settings-errors.js";
import {
  applyProviderConfigurationMutation,
  providerSettingsMutationChangesExecutionAuthority,
  type ProviderConfigurationMutation,
} from "./provider-settings-mutations.js";
import { projectProviderSettings } from "./provider-settings-projector.js";
import type {
  CanonicalProviderSnapshotReader,
  ProviderAccountDependencyCoordinator,
  ProviderAccountLifecycleCoordinator,
  ProviderLoginCoordinator,
  ProviderSettingsRuntimeMutationInput,
  ProviderSettingsRuntimeCoordinator,
} from "./provider-settings-coordinators.js";
import type { GenericHarnessModelCatalogReader } from "./generic-harness-model-catalog.js";
import {
  assertProviderSettingsAction,
  coordinatorLoginHarness,
  coordinatorLoginMethods,
  requireCoordinatorLifecycleAccount,
  supportedProviderSettingsActions,
} from "./provider-settings-capability-policy.js";
import {
  currentProviderConnectionAttempt,
  hashProviderSettingsMutation,
  sameProviderDependencyCounts,
} from "./provider-settings-receipts.js";
import {
  FundedAiFundingSummaryClientError,
  type FundedAiFundingSummaryReader,
} from "../funded-ai-funding-summary-client.js";
import { readProviderSettingsEnrichment, type ProviderSettingsEnrichment } from "./provider-settings-enrichment.js";

const CONFIG_PATH = "system/ai-providers/settings.json";
const PRIVATE_DIRECTORY = ".matrix-private";
const DEFAULT_PROJECTION_AGE_MS = 5 * 60_000;
const SECRET_MAX_CHARS = 64 * 1024;

export { ProviderSettingsStoreError } from "./provider-settings-errors.js";
export type {
  CanonicalProviderSnapshotReader,
  ProviderAccountDependencyCoordinator,
  ProviderAccountLifecycleCoordinator,
  ProviderLoginCoordinator,
  ProviderSettingsRuntimeCoordinator,
} from "./provider-settings-coordinators.js";
export interface ProviderSettingsStoreWriter extends Partial<NativeLoginAdoptionStore> {
  getDiscoveryPreview?(): Promise<ProviderSettingsSnapshot>;
  getSnapshot(options?: ProviderSnapshotReadOptions): Promise<ProviderSettingsSnapshot>;
  getManagedCreditObservation?(options?: { signal?: AbortSignal; includeDailyCreditSpend?: boolean }): Promise<ProviderManagedCreditObservation>;
  mutate(mutation: ProviderSettingsMutation): Promise<ProviderSettingsMutationResponse>;
  /** Server-only observation. Calling this never changes the native account or saved Settings. */
  captureExistingCodexLoginProof?(): Promise<NativeAccountCompletionProof | null>;
  /** Defer passive Codex bookkeeping until the explicit native completion settles. */
  deferCodexNativeRecovery?(): () => void;
  /** Server-only completion; never accepts a client-supplied source or proof. */
  completeCodexNativeLogin?(input: { harnessInstanceId: string; expectedRevision: number; idempotencyKey: string; verifyNativeAccount?: NativeAccountCompletionProof }): Promise<ProviderSettingsMutationResponse>;
  completeClaudeNativeLogin?(input: { harnessInstanceId: string; expectedRevision: number; idempotencyKey: string }): Promise<ProviderSettingsMutationResponse>;
  completeClaudeKeyConnection?(input: { harnessInstanceId: string; expectedRevision: number; idempotencyKey: string }): Promise<ProviderSettingsMutationResponse>;
}
interface ProviderSettingsStoreOptions {
  observationScope?: () => "canonical_matrix" | undefined;
  prepareNativeCodexRevocation?: () => Promise<() => Promise<void>>;
  /** Drains shared project AI before a mutation can invalidate its current owner route. */
  prepareSharedAiRouteChange?: () => Promise<void>;
  claudeNativeAccountMetadataReader?: ClaudeNativeAccountMetadataReader;
  codexNativeAccountMetadataReader?: CodexNativeAccountMetadataReader;
  hermesNativeAccountMetadataReader?: () => Promise<CodexNativeAccountMetadata | null>;
  homePath: string;
  providerSnapshotReader: CanonicalProviderSnapshotReader;
  privateRootPath?: string;
  dependencyCoordinator?: ProviderAccountDependencyCoordinator;
  accountLifecycle?: ProviderAccountLifecycleCoordinator;
  loginCoordinator?: ProviderLoginCoordinator;
  runtimeCoordinator?: ProviderSettingsRuntimeCoordinator;
  now?: () => Date;
  idGenerator?: () => string;
  maxProjectionAgeMs?: number;
  fundingSummaryReader?: FundedAiFundingSummaryReader;
  genericModelCatalogReader?: GenericHarnessModelCatalogReader;
}

export class ProviderSettingsStore implements ProviderSettingsStoreWriter {
  readonly configurationPath: string;
  readonly secretsPath: string;
  readonly #observationScope?: ProviderSettingsStoreOptions["observationScope"];
  readonly #reader: CanonicalProviderSnapshotReader;
  readonly #prepareNativeCodexRevocation?: () => Promise<() => Promise<void>>;
  readonly #prepareSharedAiRouteChange?: () => Promise<void>;
  readonly #claudeAccountMetadata?: ClaudeNativeAccountMetadataReader;
  readonly #nativeAccountMetadata?: CodexNativeAccountMetadataReader;
  readonly #hermesAccountMetadata?: () => Promise<CodexNativeAccountMetadata | null>;
  readonly #dependencies?: ProviderAccountDependencyCoordinator;
  readonly #lifecycle?: ProviderAccountLifecycleCoordinator;
  readonly #login?: ProviderLoginCoordinator;
  readonly #runtime?: ProviderSettingsRuntimeCoordinator;
  readonly #now: () => Date;
  readonly #id: () => string;
  readonly #maxProjectionAgeMs: number;
  readonly #fundingSummary?: FundedAiFundingSummaryReader;
  readonly #genericModelCatalog?: GenericHarnessModelCatalogReader;
  readonly #readRuntimeRecovery: (refresh: boolean) => Promise<void>;
  #writeTail: Promise<void> = Promise.resolve();
  #mutationGeneration = 0;
  readonly #prepareNativeAccounts = createSettingsAllowanceObservations();
  readonly #homePath: string;
  #codexNativeRecoveryDeferrals = 0;
  readonly #recoverCodexNativeConnection = createCodexNativeConnectionRecovery(input => this.completeCodexNativeLogin(input),
    input => this.recordCodexConsentAlias(input));

  constructor(options: ProviderSettingsStoreOptions) {
    if (!options.homePath) throw new Error("Provider settings home path is required");
    if (!options.providerSnapshotReader) throw new Error("Canonical provider snapshot reader is required");
    const homePath = resolve(options.homePath);
    this.#homePath = homePath;
    this.configurationPath = join(homePath, CONFIG_PATH);
    const privateRoot = resolve(options.privateRootPath
      ?? join(dirname(homePath), PRIVATE_DIRECTORY, basename(homePath)));
    if (privateRoot === homePath || privateRoot.startsWith(`${homePath}/`)) {
      throw new Error("Provider secret storage must be outside the synced owner home");
    }
    this.secretsPath = join(privateRoot, "ai-provider-secrets.json");
    this.#observationScope = options.observationScope;
    this.#reader = options.providerSnapshotReader;
    this.#claudeAccountMetadata = options.claudeNativeAccountMetadataReader;
    this.#nativeAccountMetadata = options.codexNativeAccountMetadataReader;
    this.#prepareNativeCodexRevocation = options.prepareNativeCodexRevocation;
    this.#prepareSharedAiRouteChange = options.prepareSharedAiRouteChange;
    this.#hermesAccountMetadata = options.hermesNativeAccountMetadataReader;
    this.#dependencies = options.dependencyCoordinator;
    this.#lifecycle = options.accountLifecycle;
    this.#login = options.loginCoordinator;
    this.#runtime = options.runtimeCoordinator;
    this.#now = options.now ?? (() => new Date());
    this.#id = options.idGenerator ?? randomUUID;
    this.#maxProjectionAgeMs = Math.max(
      1,
      Math.min(options.maxProjectionAgeMs ?? DEFAULT_PROJECTION_AGE_MS, 30 * 60_000),
    );
    this.#fundingSummary = options.fundingSummaryReader;
    this.#genericModelCatalog = options.genericModelCatalogReader;
    this.#readRuntimeRecovery = createProviderRuntimeRecoveryReader(this.#runtime);
  }

  async #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.#writeTail;
    let release = () => {};
    this.#writeTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await operation(); } finally { release(); }
  }

  async #canonical(options: ProviderSnapshotReadOptions = {}): Promise<AiProviderSnapshotV3> {
    try {
      const { refresh = false, suppressFundedProbes, ownerKeyPreflight, signal, admissionScope, nativeObservationDeadline } = options;
      const snapshot = AiProviderSnapshotV3Schema.parse(await this.#reader.getSnapshot({ refresh,
        ...(options.includeDisabledOpenCodeDiscovery ? { includeDisabledOpenCodeDiscovery: true } : {}),
        ...(suppressFundedProbes ? { suppressFundedProbes: true } : {}),
        ...(ownerKeyPreflight ? { ownerKeyPreflight } : {}), ...(signal ? { signal } : {}),
        ...(admissionScope ? { admissionScope } : {}),
        ...(nativeObservationDeadline !== undefined ? { nativeObservationDeadline } : {}),
      }));
      const age = this.#now().getTime() - Date.parse(snapshot.refreshedAt);
      if (!Number.isFinite(age) || age < -60_000 || age > this.#maxProjectionAgeMs) {
        throw new Error("Stale canonical provider projection");
      }
      return snapshot;
    } catch (error) {
      console.warn(
        "[provider-settings] Canonical provider projection unavailable:",
        error instanceof Error ? error.name : "UnknownError",
      );
      throw new ProviderSettingsStoreError("projection_unavailable", 503);
    }
  }

  async #configuration(canonical: AiProviderSnapshotV3, enrichment?: ProviderSettingsEnrichment): Promise<ProviderSettingsConfiguration> {
    try {
      return await timeSettingsStage("saved_configuration", () => readProviderSettingsConfiguration(this.configurationPath, canonical, enrichment?.genericModelCatalog, this.#now()));
    } catch (error) {
      console.warn(
        "[provider-settings] Owner provider configuration unavailable:",
        error instanceof Error ? error.name : "UnknownError",
      );
      throw new ProviderSettingsStoreError("configuration_unavailable", 503);
    }
  }

  async #project(canonical: AiProviderSnapshotV3, config: ProviderSettingsConfiguration, refresh = false,
    enrichment?: ProviderSettingsEnrichment, codexNativeAccountMetadata?: CodexNativeAccountMetadata | null, hermesNativeAccountMetadata?: CodexNativeAccountMetadata | null, claudeNativeAccountMetadata?: ClaudeNativeAccountMetadata | null, claudeNativeSignedOut?: ClaudeNativeSignedOut | null) {
    try {
      const resolvedEnrichment = enrichment ?? await readProviderSettingsEnrichment({
        canonical, fundingSummary: this.#fundingSummary,
        genericModelCatalog: this.#genericModelCatalog, refresh,
        catalogFailureHarnesses: [...new Set(config.harnesses.flatMap((harness) =>
          harness.harness === "pi" || harness.harness === "opencode"
            ? [harness.harness]
            : []))],
      });
      const { fundingSummary, fundedPolicy, chatAvailability, genericModelCatalog } = resolvedEnrichment;
      return await timeSettingsStage("snapshot_projection", () => this.#projectSettings({
        canonical,
        config,
        claudeNativeAccountMetadata,
        codexNativeAccountMetadata,
        hermesNativeAccountMetadata,
        now: this.#now(),
        dependencies: this.#dependencies,
        supportedActions: this.#supportedActions(config, canonical, claudeNativeAccountMetadata, claudeNativeSignedOut,
          codexNativeAccountMetadata, canonical.upstreamPreference !== undefined),
        fundingSummary,
        chatAvailability,
        fundedPolicy,
        fundedPolicyAuthoritative: Boolean(this.#fundingSummary),
        genericModelCatalog,
        configurationHarnessKinds: [...(this.#runtime?.supportedHarnessKinds ?? [])],
        loginMethods: (harness) => coordinatorLoginMethods({
          login: this.#login,
          harness,
          canonical,
        }),
      }));
    } catch (error) {
      if (error instanceof ProviderSettingsStoreError) throw error;
      console.warn(
        "[provider-settings] Provider settings projection failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
      throw new ProviderSettingsStoreError("projection_unavailable", 503);
    }
  }

  #supportedActions(
    config: ProviderSettingsConfiguration,
    canonical: AiProviderSnapshotV3,
    claudeNativeAccountMetadata?: ClaudeNativeAccountMetadata | null,
    claudeNativeSignedOut?: ClaudeNativeSignedOut | null,
    codexNativeAccountMetadata?: CodexNativeAccountMetadata | null,
    hasUpstreamPreference = false,
  ): ProviderSettingsSupportedAction[] {
    return supportedProviderSettingsActions({
      runtime: this.#runtime,
      login: this.#login,
      lifecycle: this.#lifecycle,
      dependencies: this.#dependencies,
      config,
      canonical,
      gatewayPolicyAuthority: this.#fundingSummary ? "platform" : "local",
      claudeNativeAccountMetadata,
      claudeNativeSignedOut,
      codexNativeAccountMetadata,
      upstreamPreferenceMutable: hasUpstreamPreference && this.#fundingSummary?.setUpstreamPreference !== undefined,
    });
  }

  #assertSupported(
    type: ProviderSettingsMutation["type"],
    config: ProviderSettingsConfiguration,
    canonical: AiProviderSnapshotV3,
    hasUpstreamPreference = false,
  ): void {
    assertProviderSettingsAction({
      type,
      supportedActions: this.#supportedActions(config, canonical, undefined, undefined, undefined, hasUpstreamPreference),
      hasDependencies: this.#dependencies !== undefined,
      hasLifecycle: this.#lifecycle !== undefined,
    });
  }

  async #managedMatrixSnapshot(options: ProviderSnapshotReadOptions): Promise<ProviderSettingsSnapshot> {
    // Use the same write generation and cheap fences as ordinary Settings reads.
    // Partial native inventory must never initialize or reconcile saved owner intent.
    const generation = await this.#serialize(async () => this.#mutationGeneration);
    const inventory = this.#canonical(options);
    const [canonical, enrichment] = await Promise.all([inventory, readProviderSettingsEnrichment({
      canonical: inventory, fundingSummary: options.suppressFundedProbes === true ? undefined : this.#fundingSummary,
      includeDailyCreditSpend: options.includeDailyCreditSpend,
      refresh: options.refresh === true, catalogFailureHarnesses: [],
    })]);
    const captured = await this.#serialize(async () => {
      options.signal?.throwIfAborted();
      if (generation !== this.#mutationGeneration) throw new ProviderSettingsStoreError("projection_unavailable", 503);
      try {
        const saved = await readSavedProviderSettingsConfiguration(this.configurationPath);
        return { config: saved ?? initialProviderSettingsConfiguration(canonical, undefined, this.#now()), absent: saved === null };
      } catch (error) {
        console.warn("[provider-settings] Owner provider configuration unavailable:", error instanceof Error ? error.name : "UnknownError");
        throw new ProviderSettingsStoreError("configuration_unavailable", 503);
      }
    });
    const snapshot = await this.#project(canonical, captured.config, options.refresh === true, enrichment);
    const accepted = await this.#serialize(async () => {
      options.signal?.throwIfAborted();
      const saved = await readSavedProviderSettingsConfiguration(this.configurationPath);
      return generation === this.#mutationGeneration
        && (captured.absent ? saved === null : saved?.revision === captured.config.revision);
    });
    if (!accepted) throw new ProviderSettingsStoreError("projection_unavailable", 503);
    if (options.admissionScope === "canonical_matrix" && this.#observationScope
      && this.#observationScope() !== "canonical_matrix") {
      throw new ProviderSettingsStoreError("projection_unavailable", 503);
    }
    return snapshot;
  }

  async getDiscoveryPreview(): Promise<ProviderSettingsSnapshot> {
    return settingsDiscoveryPreview(await readSavedProviderSettingsConfiguration(this.configurationPath), this.#now(), this.#runtime?.supportedHarnessKinds);
  }

  async getManagedCreditObservation(options: { signal?: AbortSignal; includeDailyCreditSpend?: boolean } = {}): Promise<ProviderManagedCreditObservation> {
    return readManagedCreditObservation({
      configurationPath: this.configurationPath,
      fundingSummaryReader: this.#fundingSummary,
      now: this.#now,
      signal: options.signal,
      includeDailyCreditSpend: options.includeDailyCreditSpend,
      serialize: operation => this.#serialize(operation),
      generation: () => this.#mutationGeneration,
    });
  }

  async getSnapshot(options: ProviderSnapshotReadOptions = {}): Promise<ProviderSettingsSnapshot> {
    if (this.#observationScope?.() === "canonical_matrix") options = { ...options, admissionScope: "canonical_matrix" };
    if (options.admissionScope === "managed_matrix" || options.admissionScope === "canonical_matrix") return await this.#managedMatrixSnapshot(options);
    const refresh = options.refresh === true;
    const observationScope = { signal: options.signal, deadline: Math.min(+this.#now() + FUNDED_AI_READINESS_TIMEOUTS.gatewayObservationMs,
      Number.isFinite(options.nativeObservationDeadline) ? options.nativeObservationDeadline! : Infinity) };
    await timeSettingsStage("runtime_recovery", () => this.#serialize(() => this.#readRuntimeRecovery(refresh)));
    // All inventory, funding, catalog and native probes run outside mutation
    // admission. Only configuration reconciliation and the final cheap fence
    // serialize with writes. A raced read drops optional metadata unless an
    // owner recovery read can reverify the now-committed exact Codex binding.
    let retryMetadata: CodexNativeAccountMetadata | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // A writer increments its generation before native logout/save finishes.
      // Sample only after prior admissions drain, never in the middle of one.
      const generation = await this.#serialize(async () => this.#mutationGeneration);
      const read = async () => {
        const inventory = timeSettingsStage("canonical_snapshot", () => this.#canonical({ ...options, refresh: refresh && attempt === 0,
          nativeObservationDeadline: observationScope.deadline }));
        const [canonical, enrichment] = await Promise.all([inventory, readProviderSettingsEnrichment({
          canonical: inventory, fundingSummary: options.suppressFundedProbes === true ? undefined : this.#fundingSummary,
          includeDailyCreditSpend: options.includeDailyCreditSpend, includeDisabledOpenCodeDiscovery: options.includeDisabledOpenCodeDiscovery,
          genericModelCatalog: this.#genericModelCatalog, refresh: refresh && attempt === 0, catalogFailureHarnesses: ["pi", "opencode"],
        })]);
        return { canonical, enrichment };
      };
      let captured = await renewProviderSettingsNativeObservation(await read(), this.#reader, observationScope);
      // Start optional Settings collectors while configuration is read. A pending
      // probe contributes no metadata to this response and can serve the next one.
      const nativeReads = options.includeNativeAccountMetadata && attempt === 0
        ? this.#prepareNativeAccounts({ generation, now: this.#now, options, drivers: captured.canonical.drivers,
          codex: this.#nativeAccountMetadata, claude: this.#claudeAccountMetadata }) : undefined;
      let claudeReadPending = false;
      let config = await this.#serialize(async () => generation === this.#mutationGeneration
        ? this.#configuration(captured.canonical, captured.enrichment) : null);
      if (!config) continue;
      let claudeMetadata: ClaudeNativeAccountMetadata | null = null;
      let claudeSignedOut: ClaudeNativeSignedOut | null = null;
      const repairedPrincipal: string | null = options.recoverNativeConnection && retryMetadata
        ? nativeAccountPrincipalFingerprint(retryMetadata) : null;
      const canRetainCodex: boolean = attempt === 1 && repairedPrincipal !== null
        && config.harnesses.some(row => row.harness === "codex" && row.enabled
          && row.accessSourceId === "owner_openai_profile" && row.selectedAccountId === "owner_codex"
          && row.nativeAccountConsentRevision !== undefined);
      const retainedAlias: CodexConsentAlias | null = canRetainCodex ? await this.#codexConsentAlias() : null;
      let metadata: CodexNativeAccountMetadata | null = canRetainCodex && config.harnesses.some(row => row.harness === "codex"
        && savedCodexConsentMatches(row.nativeAccountGeneration, repairedPrincipal, retainedAlias,
          retryMetadata ? nativeAccountLegacyPrincipalFingerprint(retryMetadata) : null)) ? await verifyNativeAccountMetadata(retryMetadata) as CodexNativeAccountMetadata | null : null;
      let hermesMetadata: CodexNativeAccountMetadata | null = null;
      let nativeObservationState: CodexNativeObservationState | undefined;
      if (nativeReads) {
        const [codex, hermes, claude] = await Promise.all([
          nativeReads.codex?.(), nativeReads.hermesInstalled ? this.#hermesAccountMetadata?.() : undefined, nativeReads.claude?.(),
        ]);
        claudeReadPending = Boolean(options.backgroundNativeAccountUsage && nativeReads.claude && claude === undefined);
        nativeObservationState = codex?.state;
        // Null/cooldown is already unavailable; do not run another full probe.
        if (codex?.metadata || hermes || claude) {
          captured = await read();
          [metadata, hermesMetadata, claudeMetadata] = await Promise.all([
            timeChatSendStage("codex_identity_verify", () => verifyNativeAccountMetadata(codex?.metadata)), verifyNativeAccountMetadata(hermes),
            timeChatSendStage("claude_identity", () => verifyNativeAccountMetadata(claude)) as Promise<ClaudeNativeAccountMetadata | null>,
          ]);
          if (codex?.metadata && !metadata) nativeObservationState = this.#nativeAccountMetadata?.identityFailureState?.(codex.metadata) ?? "unavailable";
          retryMetadata = metadata;
          config = await this.#serialize(async () => generation === this.#mutationGeneration
            ? this.#configuration(captured.canonical, captured.enrichment) : null);
          if (!config) continue;
        }
      }
      retryMetadata = metadata;
      if (options.includeNativeAccountMetadata && attempt === 0 && !claudeMetadata && !claudeReadPending
        && (!options.nativeAccountHarnesses || options.nativeAccountHarnesses.includes("claude_code"))
        && captured.canonical.drivers.some(driver => driver.id === "claude_code" && driver.installState === "installed")) {
        claudeSignedOut = await timeChatSendStage("claude_identity", () => readVerifiedClaudeNativeSignedOut(this.#claudeAccountMetadata?.readSignedOut));
      }
      options.signal?.throwIfAborted();
      // Optional funding/account metadata must not turn profile expiry into logout.
      // Reobserve outside the writer lock; the existing generation/revision fence
      // still rejects an owner mutation raced by this read.
      const renewed = await renewProviderSettingsNativeObservation(captured, this.#reader, observationScope);
      if (renewed !== captured) {
        captured = renewed;
        config = await this.#serialize(async () => generation === this.#mutationGeneration
          ? this.#configuration(captured.canonical, captured.enrichment) : null);
        if (!config) continue;
      }
      const snapshot = await this.#project(captured.canonical, config, refresh, captured.enrichment, metadata, hermesMetadata, claudeMetadata, claudeSignedOut);
      const accepted = await this.#serialize(async () => {
        options.signal?.throwIfAborted();
        const saved = await readSavedProviderSettingsConfiguration(this.configurationPath);
        return generation === this.#mutationGeneration && saved?.revision === config.revision;
      });
      if (accepted) {
        if (options.recoverNativeConnection && options.includeNativeAccountMetadata) {
          try {
            const alias = await this.#codexConsentAlias();
            const recovered = this.#codexNativeRecoveryDeferrals === 0
              ? await this.#recoverCodexNativeConnection(config, metadata, alias) : null;
            if (recovered) {
              // Completion reads identity without quota and projects only its own
              // account. Reverify the requested enrichment before rebuilding the
              // response at the committed revision, including other providers.
              [metadata, hermesMetadata, claudeMetadata] = await Promise.all([
                verifyNativeAccountMetadata(metadata), verifyNativeAccountMetadata(hermesMetadata),
                verifyNativeAccountMetadata(claudeMetadata),
              ]);
              if (!metadata) throw new ProviderSettingsStoreError("projection_unavailable", 503);
              const repaired = await this.#serialize(async () => ({
                config: await readSavedProviderSettingsConfiguration(this.configurationPath),
                generation: this.#mutationGeneration,
              }));
              if (!repaired.config || repaired.config.revision !== recovered.revision) continue;
              const current = await renewProviderSettingsNativeObservation(captured, this.#reader, observationScope);
              const enriched = await this.#project(current.canonical, repaired.config, refresh, current.enrichment,
                metadata, hermesMetadata, claudeMetadata, claudeSignedOut);
              const acceptedRepair = await this.#serialize(async () => {
                options.signal?.throwIfAborted();
                const saved = await readSavedProviderSettingsConfiguration(this.configurationPath);
                return repaired.generation === this.#mutationGeneration && saved?.revision === recovered.revision;
              });
              if (acceptedRepair) {
                if (metadata.authMethod === "terminal") nativeReads?.startCodexUsage?.();
                return enriched;
              }
              continue;
            }
          } catch (error) {
            if (error instanceof ProviderSettingsStoreError && error.code === "revision_conflict") continue;
            throw error;
          }
        }
        if (metadata?.authMethod === "terminal") nativeReads?.startCodexUsage?.();
        return markCodexCatalogObservation(snapshot, config, nativeObservationState);
      }
    }
    throw new ProviderSettingsStoreError("projection_unavailable", 503);
  }

  /**
   * Canonical route inventory fenced by the saved Provider Settings revision.
   * Collaboration persists that revision as route provenance instead of the
   * raw provider service's inventory revision.
   */
  async getCanonicalCollaborationSnapshot(
    options: ProviderSnapshotReadOptions = {},
  ): Promise<AiProviderSnapshotV3> {
    if (this.#observationScope?.() === "canonical_matrix") {
      options = { ...options, admissionScope: "canonical_matrix" };
    }
    await this.#serialize(() => this.#readRuntimeRecovery(options.refresh === true));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const generation = await this.#serialize(async () => this.#mutationGeneration);
      const canonical = await this.#canonical({ ...options, refresh: options.refresh === true && attempt === 0 });
      const config = await this.#serialize(async () => generation === this.#mutationGeneration
        ? this.#configuration(canonical)
        : null);
      if (!config) continue;
      const nativeCodexSubscription = config.harnesses.some((harness) => harness.harness === "codex"
        && harness.enabled && harness.accessSourceId === "owner_openai_profile");
      const nativeClaudeSubscription = config.harnesses.some((harness) => harness.harness === "claude"
        && harness.enabled && harness.accessSourceId === "owner_claude_profile");
      let projected: ProviderSettingsSnapshot | undefined;
      const { codexMetadata, claudeMetadata } = await readCollaborationNativeAccounts({
        config, chatRoute: options.collaborationChatRoute,
        codex: this.#nativeAccountMetadata, claude: this.#claudeAccountMetadata,
      });
      if (nativeCodexSubscription || nativeClaudeSubscription) {
        try {
          // Owner-paid native readiness is independent of Matrix funding and
          // generic catalogs. This hot admission path must honor suppressed
          // funded probes and project only canonical inventory + saved consent.
          projected = await this.#projectSettings({
            canonical,
            config,
            claudeNativeAccountMetadata: claudeMetadata,
            codexNativeAccountMetadata: codexMetadata,
            now: this.#now(),
            supportedActions: [],
          });
        } catch (error: unknown) {
          console.warn("[provider-settings] Native collaboration projection unavailable:",
            error instanceof Error ? error.name : "UnknownError");
          throw new ProviderSettingsStoreError("projection_unavailable", 503);
        }
      }
      const codexQualified = qualifyNativeCodexCollaborationRoute(canonical, config, projected);
      const qualified = qualifyNativeClaudeCollaborationRoute(codexQualified, config, projected, claudeMetadata);
      const accepted = await this.#serialize(async () => {
        options.signal?.throwIfAborted();
        const saved = await readSavedProviderSettingsConfiguration(this.configurationPath);
        return generation === this.#mutationGeneration && saved?.revision === config.revision;
      });
      if (accepted) {
        return AiProviderSnapshotV3Schema.parse({
          ...qualified,
          revision: config.revision,
          active: savedCollaborationRoute(qualified, config, projected, options.collaborationChatRoute),
        });
      }
    }
    throw new ProviderSettingsStoreError("projection_unavailable", 503);
  }

  async setAccountSecret(accountId: string, value: string): Promise<void> {
    await this.#serialize(async () => {
      this.#mutationGeneration += 1;
      const canonical = await this.#canonical();
      if (!canonical.accounts.some((account) => account.id === accountId)) {
        throw new ProviderSettingsStoreError("not_found", 404);
      }
      const secrets = await this.#readSecrets();
      secrets.accounts[accountId] = z.string().min(1).max(SECRET_MAX_CHARS).parse(value);
      await writeProviderJsonAtomic(this.secretsPath, secrets);
    });
  }

  async #readSecrets() {
    try { return await readProviderSecrets(this.secretsPath); }
    catch (error) {
      console.warn("[provider-settings] Provider secret storage unavailable");
      throw new ProviderSettingsStoreError("configuration_unavailable", 503);
    }
  }

  async #deleteSecret(accountId: string): Promise<void> {
    const secrets = await this.#readSecrets();
    if (!(accountId in secrets.accounts)) return;
    delete secrets.accounts[accountId];
    await writeProviderJsonAtomic(this.secretsPath, secrets);
  }

  async #coordinate(
    operation: () => Promise<void>,
    code: "lifecycle_unavailable" | "dependency_unavailable" | "runtime_unavailable",
  ): Promise<void> {
    try {
      await operation();
    } catch (error) {
      if (error instanceof ProviderSettingsStoreError) throw error;
      console.warn("[provider-settings] Provider coordination failed");
      throw new ProviderSettingsStoreError(code, 503);
    }
  }

  async #rollbackRuntime(input: ProviderSettingsRuntimeMutationInput): Promise<void> {
    try {
      await this.#runtime!.rollbackConfiguration(input);
    } catch (error) {
      console.warn(
        "[provider-settings] Provider runtime rollback failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
      throw new ProviderSettingsStoreError("runtime_unavailable", 503);
    }
  }

  async #exactDependencies(
    accountId: string,
    config: ProviderSettingsConfiguration,
    expected: ProviderDependencyCounts,
  ): Promise<ProviderDependencyCounts> {
    if (!this.#dependencies) throw new ProviderSettingsStoreError("dependency_unavailable", 503);
    let actual: ProviderDependencyCounts;
    try {
      actual = await readLifecycleAccountDependencies({ accountId, config, reader: this.#dependencies });
    } catch (error) {
      console.warn("[provider-settings] Account dependency check unavailable");
      throw new ProviderSettingsStoreError("dependency_unavailable", 503);
    }
    if (!sameProviderDependencyCounts(actual, expected)) {
      throw new ProviderSettingsStoreError("revision_conflict", 409, {
        latestRevision: config.revision,
      });
    }
    return actual;
  }

  async #connectionAttempt(
    mutation: Extract<ProviderSettingsMutation, { type: "start_login" }>,
    harness: ProviderSettingsConfiguration["harnesses"][number],
    snapshot: ProviderSettingsSnapshot,
    canonical: AiProviderSnapshotV3,
  ): Promise<ProviderConnectionAttempt> {
    const methods = coordinatorLoginMethods({ login: this.#login, harness, canonical });
    if (!methods.includes(mutation.method)) {
      throw new ProviderSettingsStoreError("invalid_request", 400);
    }
    const account = mutation.accountId === null
      ? null
      : snapshot.accounts.find((candidate) => candidate.id === mutation.accountId);
    if (mutation.accountId !== null && !account) {
      throw new ProviderSettingsStoreError("not_found", 404);
    }
    if (account && account.providerId !== harness.route.providerId) {
      throw new ProviderSettingsStoreError("invalid_route", 400);
    }
    if (!this.#login) throw new ProviderSettingsStoreError("lifecycle_unavailable", 503);
    try {
      const attempt = ProviderConnectionAttemptSchema.parse(await this.#login.startLogin({
        mutation,
        harness: {
          ...coordinatorLoginHarness({ harness, canonical }),
          providerId: harness.route.providerId,
          modelId: harness.route.modelId,
        },
      }));
      if (attempt.harnessInstanceId !== harness.id || attempt.accountId !== mutation.accountId
        || attempt.method !== mutation.method) {
        throw new Error("Incoherent provider login attempt");
      }
      return attempt;
    } catch (error) {
      if (error instanceof ProviderSettingsStoreError) throw error;
      console.warn("[provider-settings] Provider login coordination failed");
      throw new ProviderSettingsStoreError("lifecycle_unavailable", 503);
    }
  }

  async #persist(
    config: ProviderSettingsConfiguration,
    mutation: Pick<ProviderSettingsMutation, "idempotencyKey">,
    payloadHash: string,
    attempt?: ProviderConnectionAttempt,
  ) {
    config.revision += 1;
    config.receipts.push({
      key: mutation.idempotencyKey,
      payloadHash,
      appliedRevision: config.revision,
      ...(attempt ? { attempt } : {}),
    });
    if (config.receipts.length > MAX_PROVIDER_SETTINGS_RECEIPTS) {
      config.receipts.splice(0, config.receipts.length - MAX_PROVIDER_SETTINGS_RECEIPTS);
    }
    const validated = ProviderSettingsConfigurationSchema.parse(config);
    try { await writeProviderJsonAtomic(this.configurationPath, validated); }
    catch (error) {
      console.warn(
        "[provider-settings] Failed to persist owner provider configuration:",
        error instanceof Error ? error.name : "UnknownError",
      );
      throw new ProviderSettingsStoreError("configuration_unavailable", 503);
    }
    return validated;
  }

  #readNativeLoginAdoptionObservations(
    canonical: AiProviderSnapshotV3, intent: "review" | "confirm",
    selected = new Set(["claude", "codex"]),
  ) {
    const installed = (driverId: string) => canonical.drivers.some(row => row.id === driverId && row.installState === "installed");
    const claude = async (): Promise<NativeLoginObservation & { metadata: ClaudeNativeAccountMetadata | null }> => {
      if (!selected.has("claude") || !installed("claude_code")) return { metadata: null, signedOut: false };
      const metadata = await verifyNativeAccountMetadata(await this.#claudeAccountMetadata?.(false));
      const signedOut = !metadata && intent === "review"
        && Boolean(await readVerifiedClaudeNativeSignedOut(this.#claudeAccountMetadata?.readSignedOut));
      return { metadata, signedOut };
    };
    const codex = async (): Promise<NativeLoginObservation> => {
      if (!selected.has("codex") || !installed("codex")) return { metadata: null, signedOut: false };
      const observation = intent === "review" ? await this.#nativeAccountMetadata?.observeIdentity?.() : undefined;
      const metadata = observation ? observation.metadata : await this.#nativeAccountMetadata?.({
        includeUsage: false, ...(intent === "confirm" ? { purpose: "native_completion" } : {}),
      });
      return { metadata: await verifyNativeAccountMetadata(metadata), signedOut: observation?.state === "signed_out" };
    };
    return Promise.all([claude(), codex()]).then(([claude, codex]) => ({ claude, codex }));
  }

  async getFirstRunCatalogSettings(options: ProviderSnapshotReadOptions): Promise<ProviderSettingsSnapshot> {
    const generation = await this.#serialize(async () => this.#mutationGeneration);
    const canonical = await this.#canonical({ ...options, suppressFundedProbes: true, suppressOwnerProbes: true });
    const [enrichment, native] = await Promise.all([
      readProviderSettingsEnrichment({ canonical, refresh: false, catalogFailureHarnesses: [] }),
      this.#readNativeLoginAdoptionObservations(canonical, "review", new Set(
        options.nativeAccountHarnesses?.map(harness => harness === "claude_code" ? "claude" : harness) ?? [],
      )),
    ]);
    options.signal?.throwIfAborted();
    return this.#serialize(async () => {
      if (generation !== this.#mutationGeneration) throw new ProviderSettingsStoreError("configuration_unavailable", 503);
      const config = await readSavedProviderSettingsConfiguration(this.configurationPath)
        ?? initialProviderSettingsConfiguration(canonical, enrichment.genericModelCatalog);
      return this.#project(canonical, config, false, enrichment, native.codex.metadata, null, native.claude.metadata);
    });
  }

  readonly prepareNativeLoginAdoption: NativeLoginAdoptionStore["prepareNativeLoginAdoption"] = async signal => {
    const generation = await this.#serialize(async () => this.#mutationGeneration);
    const canonical = await this.#canonical({ suppressFundedProbes: true, suppressOwnerProbes: true, signal });
    const observations = await this.#readNativeLoginAdoptionObservations(canonical, "review");
    signal.throwIfAborted();
    return this.#serialize(async () => {
      signal.throwIfAborted();
      if (generation !== this.#mutationGeneration) throw new ProviderSettingsStoreError("configuration_unavailable", 503);
      const config = await readSavedProviderSettingsConfiguration(this.configurationPath)
        ?? initialProviderSettingsConfiguration(canonical);
      const snapshot = await this.#project(canonical, config, false, { genericModelCatalog: undefined },
        observations.codex.metadata, null, observations.claude.metadata);
      return previewNativeLoginAdoption({ config, snapshot, observations, canAdopt: this.#runtime?.isRecoveryReady() === true });
    });
  };

  #nativeLoginReceipt(config: ProviderSettingsConfiguration | null, input: NativeLoginAdoptionReceiptRequest) {
    const previous = config?.receipts.find(receipt => receipt.key === input.key);
    if (!previous) return null;
    if (previous.payloadHash !== input.payloadHash) throw new ProviderSettingsStoreError("idempotency_conflict", 409);
    return nativeLoginSettled(input, previous.appliedRevision);
  }

  readonly reconcileNativeLoginAdoption: NativeLoginAdoptionStore["reconcileNativeLoginAdoption"] = async input => {
    return this.#serialize(async () => this.#nativeLoginReceipt(await readSavedProviderSettingsConfiguration(this.configurationPath), input)
      ?? { status: "review_required" });
  };

  readonly applyNativeLoginAdoption: NativeLoginAdoptionStore["applyNativeLoginAdoption"] = async input => {
    return this.#serialize(async () => {
      const review = { status: "review_required" } as const;
      const saved = await readSavedProviderSettingsConfiguration(this.configurationPath);
      const previous = this.#nativeLoginReceipt(saved, input);
      if (previous) return previous;
      const { offer } = input;
      if (!offer || !await offer.isCurrent() || (saved?.revision ?? 0) !== offer.revision) return review;
      await this.#readRuntimeRecovery(false);
      const runtime = this.#runtime;
      if (!runtime) throw new ProviderSettingsStoreError("runtime_unavailable", 503);
      const canonical = await this.#canonical({ suppressFundedProbes: true, suppressOwnerProbes: true });
      const config = saved ?? initialProviderSettingsConfiguration(canonical);
      this.#assertSupported("set_harness_enabled", config, canonical);
      const observations = await this.#readNativeLoginAdoptionObservations(canonical, "confirm",
        new Set(offer.candidates.map(candidate => candidate.harness)));
      const proofsCurrent = () => nativeLoginProofsCurrent(offer.candidates, observations);
      if (!await proofsCurrent() || !await offer.isCurrent()) return review;
      const snapshot = await this.#project(canonical, config, false, { genericModelCatalog: undefined },
        observations.codex.metadata, null, observations.claude.metadata);
      const planned = planNativeLoginAdoption({ attempt: input, candidates: offer.candidates, config, canonical,
        snapshot, observations, id: this.#id, now: this.#now() });
      if (!planned) return review;
      this.#mutationGeneration += 1;
      await this.#coordinate(async () => { await this.#prepareSharedAiRouteChange?.(); }, "runtime_unavailable");
      if (!await proofsCurrent() || !await offer.isCurrent()) return review;
      const applied: ProviderSettingsRuntimeMutationInput[] = [];
      let committed = false;
      try {
        for (const mutation of planned) {
          applied.push(mutation);
          await runtime.applyConfiguration(mutation);
        }
        if (!await proofsCurrent() || !await offer.isCurrent()) return review;
        const persisted = await this.#persist(config, { idempotencyKey: input.key }, input.payloadHash);
        committed = true;
        return nativeLoginSettled(input, persisted.revision);
      } finally {
        if (!committed) for (const mutation of applied.reverse()) await this.#rollbackRuntime(mutation);
      }
    });
  };

  async captureExistingCodexLoginProof(): Promise<NativeAccountCompletionProof | null> {
    const account = await verifyNativeAccountMetadata(await this.#nativeAccountMetadata?.({ includeUsage: false }));
    if (account?.authMethod !== "terminal" || nativeAccountPrincipalFingerprint(account) === null) return null;
    // Completion freshly observes and verifies the current principal inside
    // mutation admission and again before the settings commit.
    return async current => sameBoundNativeAccountPrincipal(account, current);
  }

  deferCodexNativeRecovery(): () => void {
    this.#codexNativeRecoveryDeferrals += 1;
    return () => { this.#codexNativeRecoveryDeferrals -= 1; };
  }

  async completeCodexNativeLogin(input: { harnessInstanceId: string; expectedRevision: number; idempotencyKey: string; verifyNativeAccount?: NativeAccountCompletionProof }): Promise<ProviderSettingsMutationResponse> {
    const { verifyNativeAccount, ...request } = input;
    return this.#mutate({ ...request, type: "select_access_source", accessSourceId: "owner_openai_profile", enableHarness: true }, false, true, verifyNativeAccount);
  }

  /** The only projection entry point: Settings and Chat must apply the same saved
   * consent, including the same-account upgrade alias (ENG-523). */
  async #projectSettings(input: Omit<Parameters<typeof projectProviderSettings>[0], "codexConsentAlias">): Promise<ProviderSettingsSnapshot> {
    return await projectProviderSettings({ ...input,
      codexConsentAlias: input.codexNativeAccountMetadata ? await this.#codexConsentAlias() : null });
  }

  async #codexConsentAlias(): Promise<CodexConsentAlias | null> {
    return readCodexConsentAlias(this.#homePath);
  }

  /**
   * Server-only same-account upgrade of consent saved under the legacy
   * token-bound generation (ENG-523). Records an alias instead of rewriting the
   * saved row, so its configuration fingerprint, session bindings and live
   * native runners keep their identity. A different account never qualifies.
   */
  async recordCodexConsentAlias(input: { harnessInstanceId: string; expectedRevision: number; verifyNativeAccount: NativeAccountCompletionProof }): Promise<{ snapshot: ProviderSettingsSnapshot }> {
    return await this.#serialize(async () => {
      this.#mutationGeneration += 1;
      const canonical = await this.#canonical();
      const enrichment = await readProviderSettingsEnrichment({ canonical, fundingSummary: this.#fundingSummary,
        genericModelCatalog: this.#genericModelCatalog, refresh: false, catalogFailureHarnesses: ["pi", "opencode"] });
      const config = await this.#configuration(canonical, enrichment);
      if (config.revision !== input.expectedRevision) throw new ProviderSettingsStoreError("revision_conflict", 409, { latestRevision: config.revision });
      const rows = config.harnesses.filter(row => row.harness === "codex");
      const row = rows.length === 1 && rows[0]!.id === input.harnessInstanceId ? rows[0]! : undefined;
      if (!row?.nativeAccountGeneration || row.nativeAccountConsentRevision === undefined) throw new ProviderSettingsStoreError("invalid_route", 400);
      const metadata = await verifyNativeAccountMetadata(await this.#nativeAccountMetadata?.({ purpose: "native_completion" }));
      if (!metadata || metadata.authMethod !== "terminal" || !await input.verifyNativeAccount(metadata)) throw new ProviderSettingsStoreError("invalid_route", 400);
      let alias: CodexConsentAlias | null;
      try {
        alias = await upgradeCodexConsentAlias(this.#homePath, row.nativeAccountGeneration, metadata);
      } catch (error) {
        console.warn("[provider-settings] Codex consent alias unavailable:", error instanceof Error ? error.name : "UnknownError");
        throw new ProviderSettingsStoreError("configuration_unavailable", 503);
      }
      if (!alias) throw new ProviderSettingsStoreError("invalid_route", 400);
      return { snapshot: await this.#project(canonical, config, false, enrichment, metadata) };
    });
  }

  async completeClaudeNativeLogin(input: { harnessInstanceId: string; expectedRevision: number; idempotencyKey: string }): Promise<ProviderSettingsMutationResponse> {
    return this.#mutate({ ...input, type: "select_access_source", accessSourceId: "owner_claude_profile", enableHarness: true }, true);
  }

  /** Server-only: the key workflow already verified and saved the owner Anthropic key. */
  async completeClaudeKeyConnection(input: { harnessInstanceId: string; expectedRevision: number; idempotencyKey: string }): Promise<ProviderSettingsMutationResponse> {
    return this.#mutate({ ...input, type: "select_access_source", accessSourceId: "owner_anthropic_key", enableHarness: true }, false, false, undefined, true);
  }

  async mutate(input: ProviderSettingsMutation): Promise<ProviderSettingsMutationResponse> {
    return this.#mutate(input, false);
  }

  async #mutate(input: ProviderSettingsMutation, claudeNativeCompletion: boolean, codexNativeCompletion = false, verifyExpectedCodexAccount?: NativeAccountCompletionProof, claudeKeyCompletion = false): Promise<ProviderSettingsMutationResponse> {
    const parsed = ProviderSettingsMutationSchema.safeParse(input);
    if (!parsed.success) throw new ProviderSettingsStoreError("invalid_request", 400);
    return await this.#serialize(async () => {
      this.#mutationGeneration += 1;
      const mutation = parsed.data;
      const includeDisabledOpenCodeDiscovery = await shouldDiscoverOpenCodeForMutation(this.configurationPath, mutation);
      let canonical = await this.#canonical({ includeDisabledOpenCodeDiscovery });
      const enrichment = await readProviderSettingsEnrichment({ canonical, fundingSummary: this.#fundingSummary,
        genericModelCatalog: this.#genericModelCatalog, refresh: false, includeDisabledOpenCodeDiscovery, catalogFailureHarnesses: ["pi", "opencode"] });
      let config = await this.#configuration(canonical, enrichment);
      const payloadHash = hashProviderSettingsMutation(mutation);
      const duplicate = config.receipts.find((receipt) => receipt.key === mutation.idempotencyKey);
      if (duplicate) {
        if (duplicate.payloadHash !== payloadHash) {
          throw new ProviderSettingsStoreError("idempotency_conflict", 409);
        }
        const snapshot = await this.#project(canonical, config);
        const attempt = duplicate.attempt === undefined
          ? undefined
          : currentProviderConnectionAttempt(duplicate.attempt, this.#now());
        return attempt
          ? { kind: "login_attempt", snapshot, attempt }
          : { kind: "snapshot", snapshot };
      }
      if (mutation.expectedRevision !== config.revision) {
        throw new ProviderSettingsStoreError("revision_conflict", 409, {
          latestRevision: config.revision,
        });
      }
      const revokesCodex = mutation.type === "set_harness_enabled" && !mutation.enabled
        && config.harnesses.some(row => row.id === mutation.harnessInstanceId && row.harness === "codex")
        || (mutation.type === "logout_account" || mutation.type === "remove_account") && mutation.accountId === "owner_codex";
      let releaseRevocation: (() => Promise<void>) | undefined;
      const prepareRevocation = async () => {
        if (!revokesCodex) return;
        // Revocation drops the reused admission identity; logout/remove drop it again after the CLI change.
        this.#nativeAccountMetadata?.invalidateIdentity?.();
        releaseRevocation = await this.#prepareNativeCodexRevocation?.();
      };
      try {
      this.#assertSupported(claudeNativeCompletion || codexNativeCompletion || claudeKeyCompletion
        ? "set_harness_enabled" : mutation.type, config, canonical,
        canonical.upstreamPreference !== undefined);
      if (mutation.type === "set_gateway_upstream") {
        const setPreference = this.#fundingSummary?.setUpstreamPreference;
        if (!setPreference) throw new ProviderSettingsStoreError("runtime_unavailable", 503);
        try {
          const upstreamPreference = await setPreference({
            idempotencyKey: mutation.idempotencyKey,
            expectedRevision: mutation.expectedUpstreamRevision,
            selectedUpstream: mutation.selectedUpstream,
          });
          return ProviderSettingsMutationResponseSchema.parse({
            kind: "snapshot",
            snapshot: await this.#project(AiProviderSnapshotV3Schema.parse({ ...canonical, upstreamPreference }),
              config, false, enrichment),
          });
        } catch (error) {
          if (error instanceof ProviderSettingsStoreError) throw error;
          if (error instanceof FundedAiFundingSummaryClientError && error.code === "revision_conflict") {
            throw new ProviderSettingsStoreError("revision_conflict", 409);
          }
          console.warn("[provider-settings] Matrix upstream preference update failed:",
            error instanceof Error ? error.name : "UnknownError");
          throw new ProviderSettingsStoreError("runtime_unavailable", 503);
        }
      }
      // Read and revalidate the current native principal inside mutation admission.
      // The earlier UI snapshot is not authority for changing a saved route.
      const nativeClaudeLifecycle = (mutation.type === "logout_account" || mutation.type === "remove_account")
        && mutation.accountId === "owner_claude_profile";
      let claudeMetadata = claudeNativeCompletion || nativeClaudeLifecycle
        ? await verifyNativeAccountMetadata(await this.#claudeAccountMetadata?.(false)) : null;
      let claudeSignedOut = nativeClaudeLifecycle && mutation.type === "remove_account" && !claudeMetadata
        ? await readVerifiedClaudeNativeSignedOut(this.#claudeAccountMetadata?.readSignedOut) : null;
      if (claudeNativeCompletion && !claudeMetadata) throw new ProviderSettingsStoreError("invalid_route", 400);
      let codexMetadata = (codexNativeCompletion || (mutation.type === "logout_account" || mutation.type === "remove_account") && mutation.accountId === "owner_codex") ? await verifyNativeAccountMetadata(await this.#nativeAccountMetadata?.(codexNativeCompletion ? { purpose: "native_completion" } : undefined)) : null;
      if (codexNativeCompletion && (!codexMetadata || codexMetadata.authMethod !== "terminal" || verifyExpectedCodexAccount && !await verifyExpectedCodexAccount(codexMetadata))) throw new ProviderSettingsStoreError("invalid_route", 400);
      const snapshot = await this.#project(canonical, config, false, enrichment, codexMetadata, null, claudeMetadata);
      if (codexNativeCompletion) assertCodexNativeLoginSelection({ mutation, snapshot });
      if (claudeNativeCompletion) assertClaudeNativeLoginSelection({ mutation, snapshot });
      if (claudeKeyCompletion) assertClaudeKeyConnectionSelection({ mutation, snapshot });
      for (const account of snapshot.accounts) {
        const existingProfile = config.accountProfiles.find(profile => profile.id === account.id);
        if (existingProfile) {
          if (codexNativeCompletion && account.id === "owner_codex" && account.accessSourceId === "owner_openai_profile") existingProfile.authMethod = "terminal";
          continue;
        }
        config.accountProfiles.push({
          id: account.id,
          providerId: account.providerId,
          displayName: account.displayName,
          authMethod: account.authMethod,
          accessSourceId: account.accessSourceId,
        });
      }
      let attempt: ProviderConnectionAttempt | undefined;
      let runtimeMutation: ProviderSettingsRuntimeMutationInput | undefined;
      const previousConfig = structuredClone(config);
      const handled = applyProviderConfigurationMutation({
        mutation,
        config,
        canonical,
        snapshot,
        id: this.#id,
        now: this.#now(),
      });
      if (providerSettingsMutationChangesExecutionAuthority(mutation)) {
        try {
          await this.#prepareSharedAiRouteChange?.();
        } catch (error: unknown) {
          console.warn("[provider-settings] shared AI route revocation failed",
            error instanceof Error ? error.name : "UnknownError");
          throw new ProviderSettingsStoreError("runtime_unavailable", 503);
        }
      }
      if (codexNativeCompletion) {
        const generation = codexMetadata && nativeAccountPrincipalFingerprint(codexMetadata);
        const target = config.harnesses.find(row => "harnessInstanceId" in mutation && row.id === mutation.harnessInstanceId);
        if (!generation || !target) throw new ProviderSettingsStoreError("invalid_route", 400);
        target.nativeAccountGeneration = generation;
        target.nativeAccountConsentRevision = config.revision + 1;
      } else if (mutation.type === "set_harness_enabled" && !mutation.enabled) {
        const target = config.harnesses.find(row => row.id === mutation.harnessInstanceId && row.harness === "codex");
        if (target) { delete target.nativeAccountGeneration; delete target.nativeAccountConsentRevision; }
      } else if ((mutation.type === "logout_account" || mutation.type === "remove_account") && mutation.accountId === "owner_codex") {
        for (const target of config.harnesses.filter(row => row.harness === "codex")) {
          delete target.nativeAccountGeneration; delete target.nativeAccountConsentRevision;
        }
      }
      if (handled) {
        await prepareRevocation();
        runtimeMutation = {
          mutation: mutation as ProviderConfigurationMutation,
          idempotencyKey: mutation.idempotencyKey,
          before: previousConfig,
          after: structuredClone(config),
          canonical: structuredClone(canonical),
          snapshot: structuredClone(snapshot),
          ...(claudeNativeCompletion ? { claudeNativeCompletion: true } : {}),
          ...(claudeKeyCompletion ? { claudeKeyCompletion: true } : {}),
          ...(codexNativeCompletion ? { codexNativeCompletion: true } : {}),
        };
        try {
          await this.#runtime!.applyConfiguration(runtimeMutation);
        } catch (error) {
          if (error instanceof ProviderSettingsStoreError) throw error;
          console.warn("[provider-settings] Provider runtime configuration failed");
          throw new ProviderSettingsStoreError("runtime_unavailable", 503);
        }
        try {
          canonical = await this.#canonical({ refresh: true });
        } catch (error) {
          await this.#rollbackRuntime(runtimeMutation);
          throw error;
        }
      }
      if (!handled) {
        switch (mutation.type) {
        case "start_login": {
          const harness = config.harnesses.find((candidate) => candidate.id === mutation.harnessInstanceId);
          if (!harness) throw new ProviderSettingsStoreError("not_found", 404);
          attempt = await this.#connectionAttempt(mutation, harness, snapshot, canonical);
          break;
        }
        case "logout_account": {
          if (!snapshot.accounts.some((account) => account.id === mutation.accountId)
            && !config.accountProfiles.some((account) => account.id === mutation.accountId)) {
            throw new ProviderSettingsStoreError("not_found", 404);
          }
          const account = requireCoordinatorLifecycleAccount(
            this.#lifecycle, mutation.accountId, config, canonical, claudeMetadata, claudeSignedOut, codexMetadata,
          );
          if (revokesCodex && !this.#lifecycle!.supportedActions(account).includes("logout_account")) {
            throw new ProviderSettingsStoreError("lifecycle_unavailable", 503);
          }
          await prepareRevocation();
          await this.#coordinate(() => this.#lifecycle!.logout({
            account,
            idempotencyKey: mutation.idempotencyKey,
          }), "lifecycle_unavailable");
          await this.#deleteSecret(mutation.accountId);
          if (mutation.accountId === "owner_codex") { this.#nativeAccountMetadata?.invalidateIdentity?.(); codexMetadata = null; }
          if (nativeClaudeLifecycle) { this.#claudeAccountMetadata?.invalidate?.(); claudeMetadata = null; claudeSignedOut = null; }
          canonical = await this.#canonical({ refresh: true });
          if (nativeClaudeLifecycle) {
            claudeMetadata = await verifyNativeAccountMetadata(await this.#claudeAccountMetadata?.(false));
            if (!claudeMetadata) claudeSignedOut = await readVerifiedClaudeNativeSignedOut(this.#claudeAccountMetadata?.readSignedOut);
          }
          break;
        }
        case "remove_account": {
          if (!snapshot.accounts.some((account) => account.id === mutation.accountId)
            && !config.accountProfiles.some((account) => account.id === mutation.accountId)) {
            throw new ProviderSettingsStoreError("not_found", 404);
          }
          const accountStillCanonical = snapshot.accounts.some((account) => account.id === mutation.accountId);
          const counts = accountStillCanonical
            ? await this.#exactDependencies(mutation.accountId, config, mutation.dependencyGuard)
            : mutation.dependencyGuard;
          if (Object.values(counts).some((count) => count > 0)) {
            throw new ProviderSettingsStoreError("account_in_use", 409);
          }
          const account = requireCoordinatorLifecycleAccount(
            this.#lifecycle, mutation.accountId, config, canonical, claudeMetadata, claudeSignedOut, codexMetadata,
          );
          if (revokesCodex && !this.#lifecycle!.supportedActions(account).includes("remove_account")) {
            throw new ProviderSettingsStoreError("lifecycle_unavailable", 503);
          }
          await prepareRevocation();
          await this.#coordinate(() => this.#lifecycle!.remove({
            account,
            idempotencyKey: mutation.idempotencyKey,
          }), "lifecycle_unavailable");
          await this.#deleteSecret(mutation.accountId);
          if (mutation.accountId === "owner_codex") { this.#nativeAccountMetadata?.invalidateIdentity?.(); codexMetadata = null; }
          config.accountProfiles = config.accountProfiles.filter((profile) => profile.id !== mutation.accountId);
          if (nativeClaudeLifecycle) { this.#claudeAccountMetadata?.invalidate?.(); claudeMetadata = null; claudeSignedOut = null; }
          canonical = await this.#canonical({ refresh: true });
          if (nativeClaudeLifecycle) claudeMetadata = await verifyNativeAccountMetadata(await this.#claudeAccountMetadata?.(false));
          break;
        }
        case "reassign_account": {
          if (!snapshot.accounts.some((account) => account.id === mutation.fromAccountId)
            && !config.accountProfiles.some((account) => account.id === mutation.fromAccountId)) {
            throw new ProviderSettingsStoreError("not_found", 404);
          }
          const target = mutation.target;
          const targetSourceId = target.kind === "account"
            ? snapshot.accounts.find((account) => account.id === target.accountId)?.accessSourceId
            : target.accessSourceId;
          const targetSource = snapshot.accessSources.find((source) => source.id === targetSourceId);
          if (!targetSource) throw new ProviderSettingsStoreError("not_found", 404);
          const affected = config.harnesses.filter((candidate) => candidate.selectedAccountId === mutation.fromAccountId);
          if ((mutation.scope === "harnesses" || mutation.scope === "all_dependencies")
            && affected.some((candidate) => candidate.route.providerId !== targetSource.providerId
              || !targetSource.eligibleModelIds.includes(candidate.route.modelId)
              || ((candidate.harness === "pi" || candidate.harness === "opencode")
                && isEffectiveBedrockModel(snapshot, targetSource.id, candidate.route.modelId)))) {
            throw new ProviderSettingsStoreError("invalid_route", 400);
          }
          await this.#coordinate(() => this.#dependencies!.reassignDependencies({
            fromAccountId: mutation.fromAccountId,
            target: mutation.target,
            scope: mutation.scope,
            dependencyGuard: mutation.dependencyGuard,
            harnessInstanceIds: affected.map((candidate) => candidate.id),
            idempotencyKey: mutation.idempotencyKey,
          }), "dependency_unavailable");
          if (mutation.scope === "harnesses" || mutation.scope === "all_dependencies") {
            for (const candidate of affected) {
              candidate.accessSourceId = targetSource.id;
              candidate.selectedAccountId = targetSource.accountId;
            }
          }
          break;
        }
        }
      }

      try {
        if (codexNativeCompletion && (!await verifyNativeAccountMetadata(codexMetadata) || verifyExpectedCodexAccount && (!codexMetadata || !await verifyExpectedCodexAccount(codexMetadata)))) throw new ProviderSettingsStoreError("invalid_route", 400);
        if (codexNativeCompletion) assertCodexNativeLoginSelection({ mutation, snapshot: await this.#project(canonical, config, false, undefined, codexMetadata) });
        if (claudeNativeCompletion && !await verifyNativeAccountMetadata(claudeMetadata)) {
          throw new ProviderSettingsStoreError("invalid_route", 400);
        }
        if (claudeNativeCompletion) assertClaudeNativeLoginSelection({ mutation,
          snapshot: await this.#project(canonical, config, false, undefined, null, null, claudeMetadata) });
        if (claudeKeyCompletion) assertClaudeKeyConnectionSelection({ mutation, snapshot: await this.#project(canonical, config) });
        config = await this.#persist(config, mutation, payloadHash, attempt);
      } catch (error) {
        if (runtimeMutation) await this.#rollbackRuntime(runtimeMutation);
        throw error;
      }
      const projected = await this.#project(canonical, config, false, undefined, codexMetadata, null, claudeMetadata, claudeSignedOut);
      return ProviderSettingsMutationResponseSchema.parse(attempt
        ? { kind: "login_attempt", snapshot: projected, attempt }
        : { kind: "snapshot", snapshot: projected });
      } finally { await releaseRevocation?.(); }
    });
  }
}
