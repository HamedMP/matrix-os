import { timeSettingsStage } from "./settings-timing.js";
import type { MatrixOpenAiConnection } from "@matrix-os/contracts";
import type { NativeObservationReadScope } from "./hermes-observation-renewal.js";
import type { CanonicalNativeHarnessCatalogReader } from "./native-harness-canonical-projection.js";
import type { ProviderSnapshotReadOptions } from "./snapshot-read-options.js";
import { createCanonicalNativeHarnessCatalogReader } from "./native-harness-canonical-projection.js";
import type { GenericHarnessModelCatalogReader } from "./generic-harness-model-catalog.js";
import type { AgentRuntimeSource } from "../agent-config/service.js";
import { projectChatGptPlanSnapshot } from "../app-ai/chatgpt-plan-projection.js";
import {
  AiProviderReadinessSchema,
  AiProviderSnapshotV3Schema,
  FUNDED_AI_READINESS_TIMEOUTS,
  MATRIX_BEDROCK_SOURCE_ID,
  isFundedCloudflarePreviewCohortModel,
  isFundedCloudflarePreviewModel,
  AiProviderDriverViewSchema,
  type AiAccessSourceView,
  type AiProviderAccountView,
  type AiProviderReadiness,
  type AiProviderLocalObservation,
  type AiProviderSnapshotV3,
  type MatrixAnthropicConnection,
  type BotProviderConnection,
} from "@matrix-os/contracts";
import type { KernelCredentialObservationState } from "../kernel-credentials.js";
import { KERNEL_DEFAULTS } from "../kernel-settings.js";
import { ProviderCredentialStore } from "./credential-store.js";
import { ProviderHealthCache } from "./health.js";
import { fundedSourceObservation } from "./funded-source-observation.js";
import {
  AI_PROVIDER_CATALOG_VERSION,
  buildBundledModelCatalog,
  eligibleModelsForSource,
  FUNDED_PREVIEW_CHAT_ROUTES,
  OWNER_OPENAI_MODEL_IDS,
} from "./model-catalog.js";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import type { FundedAiReadinessReader } from "../funded-ai-readiness.js";
import type { CodexLocalCredentialObservation } from "../agent-launcher.js";

const HEALTH_TIMEOUT_MS = 2_000;
const CODEX_OBSERVATION_TIMEOUT_MS = 5_000;
const UNKNOWN_LOCAL_OBSERVATION: AiProviderLocalObservation = {
  state: "unknown", checkedAt: null, staleAfter: null,
};
const KERNEL_CAPABILITIES = [
  "tools",
  "resume",
  "subagents",
  "vision",
  "reasoning",
  "cancellation",
] as const;

export interface AiProviderHealthProbe {
  (sourceId: string, signal: AbortSignal, context?: ProviderSnapshotReadOptions["ownerKeyPreflight"]): Promise<AiProviderReadiness | null>;
}

export interface AiProviderSnapshotReader {
  getSnapshot(options?: ProviderSnapshotReadOptions): Promise<AiProviderSnapshotV3>;
}

interface AiProviderServiceOptions {
  /** Server phase validation runs before any observation; never renderer input. */
  observationScope?: () => "canonical_matrix" | undefined;
  /** Registered native Claude profile uses a separate account from owner API keys. */
  exposeClaudeProfileAccount?: boolean;
  nativeHarnessCatalogReader?: GenericHarnessModelCatalogReader;
  hermesRuntimeSource?: AgentRuntimeSource;
  openclawRuntimeSource?: AgentRuntimeSource;
  homePath: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  healthProbe?: AiProviderHealthProbe;
  healthCache?: ProviderHealthCache<AiProviderReadiness>;
  healthTimeoutMs?: number;
  driverInventory?: (signal: AbortSignal) => Promise<AiProviderSnapshotV3["drivers"]>;
  fundedCredentialProvider?: MatrixFundedCredentialProvider;
  fundedReadinessReader?: FundedAiReadinessReader;
  codexNativeKeyReadiness?: () => Promise<AiProviderReadiness | null>;
  codexLocalObservation?: (signal: AbortSignal) => Promise<CodexLocalCredentialObservation>;
  /** Saved source authority only; this read must not discover or enable a connection. */
  matrixOpenAiConnection?: () => Promise<MatrixOpenAiConnection | undefined>;
  matrixAnthropicConnection?: () => Promise<MatrixAnthropicConnection | undefined>;
  /** Fresh configured-owner peer authority only; no credentials or renderer owner IDs. */
  chatGptPlanObservation?: (signal: AbortSignal) => Promise<BotProviderConnection | undefined>;
}

function matchedCodexLocalObservation(
  observation: CodexLocalCredentialObservation | undefined,
  now: Date,
): AiProviderLocalObservation {
  if (!observation || observation.accessSourceId !== "owner_openai_profile") return UNKNOWN_LOCAL_OBSERVATION;
  const checkedAt = Date.parse(observation.checkedAt ?? "");
  const staleAfter = Date.parse(observation.staleAfter ?? "");
  if (!Number.isFinite(checkedAt) || checkedAt > now.getTime()
    || !Number.isFinite(staleAfter) || staleAfter <= now.getTime()) return UNKNOWN_LOCAL_OBSERVATION;
  return {
    state: observation.state,
    checkedAt: observation.checkedAt,
    staleAfter: observation.staleAfter,
  };
}

function readinessForObservation(
  state: KernelCredentialObservationState,
  kind: "matrix" | "api_key" | "profile",
  now: string,
): AiProviderReadiness {
  if (state === "ready") {
    return { state: "ready", checkedAt: now, staleAfter: null, action: "none", safeReason: null };
  }
  if (state === "setup_required") {
    return {
      state: "setup_required",
      checkedAt: null,
      staleAfter: null,
      action: kind === "api_key" ? "enter_api_key" : "connect",
      safeReason: null,
    };
  }
  if (state === "unverified") {
    return { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" };
  }
  if (state === "invalid") {
    return {
      state: "invalid",
      checkedAt: null,
      staleAfter: null,
      action: kind === "api_key" ? "enter_api_key" : "connect",
      safeReason: "auth",
    };
  }
  if (state === "unavailable") {
    return { state: "unavailable", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" };
  }
  return {
    state: "disabled",
    checkedAt: now,
    staleAfter: null,
    action: kind === "matrix" ? "contact_owner" : "connect",
    safeReason: "policy",
  };
}

function sourceFromReadiness(
  input: Omit<AiAccessSourceView, keyof AiProviderReadiness>,
  readiness: AiProviderReadiness,
): AiAccessSourceView {
  return { ...input, ...readiness };
}

function accountReadinessFromSource(
  readiness: AiProviderReadiness,
  authMethod: AiProviderAccountView["authMethod"],
): AiProviderAccountView {
  return {
    id: "owner_anthropic",
    vendor: "anthropic",
    authMethod,
    accountLabel: null,
    ...readiness,
  };
}

function readinessForDriver(
  driver: AiProviderSnapshotV3["drivers"][number] | undefined,
  now: string,
): AiProviderReadiness {
  if (driver?.installState !== "installed") {
    return {
      state: "setup_required",
      checkedAt: null,
      staleAfter: null,
      action: "open_terminal",
      safeReason: null,
    };
  }
  if (driver.health === "ready" || driver.health === "degraded") {
    return { state: "ready", checkedAt: now, staleAfter: null, action: "none", safeReason: null };
  }
  if (driver.health === "stopped" && driver.setupActions.includes("connect_account")) {
    return {
      state: "auth_required",
      checkedAt: now,
      staleAfter: null,
      action: "open_terminal",
      safeReason: "auth",
    };
  }
  if (driver.health === "unavailable") {
    return {
      state: "unavailable",
      checkedAt: now,
      staleAfter: null,
      action: "retry",
      safeReason: "provider_unavailable",
    };
  }
  return {
    state: "unknown",
    checkedAt: now,
    staleAfter: null,
    action: "retry",
    safeReason: "unknown",
  };
}

export class AiProviderService implements AiProviderSnapshotReader {
  readonly #observationScope?: AiProviderServiceOptions["observationScope"];
  readonly #credentials: ProviderCredentialStore;
  readonly #exposeClaudeProfileAccount: boolean;
  readonly #now: () => Date;
  readonly #healthProbe?: AiProviderHealthProbe;
  readonly #healthCache: ProviderHealthCache<AiProviderReadiness>;
  readonly #ownsHealthCache: boolean;
  readonly #healthTimeoutMs: number;
  readonly #nativeHarnessCatalogReader?: CanonicalNativeHarnessCatalogReader;
  readonly #driverInventory?: AiProviderServiceOptions["driverInventory"];
  readonly #fundedReadiness?: FundedAiReadinessReader;
  readonly #codexNativeKeyReadiness?: AiProviderServiceOptions["codexNativeKeyReadiness"];
  readonly #codexLocalObservation?: AiProviderServiceOptions["codexLocalObservation"];
  readonly #matrixOpenAiConnection?: AiProviderServiceOptions["matrixOpenAiConnection"];
  readonly #matrixAnthropicConnection?: AiProviderServiceOptions["matrixAnthropicConnection"];
  readonly #chatGptPlanObservation?: AiProviderServiceOptions["chatGptPlanObservation"];

  constructor(options: AiProviderServiceOptions) {
    if (!options.homePath) throw new Error("AI provider home path is required");
    this.#credentials = new ProviderCredentialStore({
      homePath: options.homePath,
      env: options.env,
      fundedCredentialProvider: options.fundedCredentialProvider,
    });
    this.#observationScope = options.observationScope;
    this.#exposeClaudeProfileAccount = options.exposeClaudeProfileAccount === true;
    this.#now = options.now ?? (() => new Date());
    this.#healthProbe = options.healthProbe;
    this.#healthCache = options.healthCache ?? new ProviderHealthCache<AiProviderReadiness>();
    this.#ownsHealthCache = options.healthCache === undefined;
    this.#healthTimeoutMs = Math.max(
      1,
      Math.min(options.healthTimeoutMs ?? HEALTH_TIMEOUT_MS, HEALTH_TIMEOUT_MS),
    );
    this.#driverInventory = options.driverInventory;
    this.#nativeHarnessCatalogReader = options.nativeHarnessCatalogReader ? createCanonicalNativeHarnessCatalogReader(options.nativeHarnessCatalogReader,
      { hermesRuntimeSource: options.hermesRuntimeSource, openclawRuntimeSource: options.openclawRuntimeSource, now: this.#now }) : undefined;
    this.#fundedReadiness = options.fundedReadinessReader;
    this.#codexNativeKeyReadiness = options.codexNativeKeyReadiness;
    this.#codexLocalObservation = options.codexLocalObservation;
    this.#matrixOpenAiConnection = options.matrixOpenAiConnection;
    this.#matrixAnthropicConnection = options.matrixAnthropicConnection;
    this.#chatGptPlanObservation = options.chatGptPlanObservation;
  }

  async #readChatGptPlanObservation(parent?: AbortSignal): Promise<BotProviderConnection | undefined> {
    if (!this.#chatGptPlanObservation) return undefined;
    parent?.throwIfAborted();
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), 2000);
    const signal = parent ? AbortSignal.any([parent, deadline.signal]) : deadline.signal;
    let abort: (() => void) | undefined;
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        abort = () => reject(new Error("Peer observation unavailable"));
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
      return await Promise.race([this.#chatGptPlanObservation(signal), cancelled]);
    } catch (error) {
      parent?.throwIfAborted();
      console.warn("[ai-providers] connected plan observation unavailable", error instanceof Error ? error.name : "UnknownError");
      return undefined;
    } finally {
      clearTimeout(timer);
      if (abort) signal.removeEventListener("abort", abort);
    }
  }

  async #readCodexLocalObservation(timeoutMs = CODEX_OBSERVATION_TIMEOUT_MS, parent?: AbortSignal): Promise<AiProviderLocalObservation | undefined> {
    if (!this.#codexLocalObservation) return undefined;
    parent?.throwIfAborted();
    if (timeoutMs <= 0) return UNKNOWN_LOCAL_OBSERVATION;
    const timeoutSignal = AbortSignal.timeout(Math.max(1, Math.floor(Math.min(timeoutMs, CODEX_OBSERVATION_TIMEOUT_MS))));
    const signal = parent ? AbortSignal.any([parent, timeoutSignal]) : timeoutSignal;
    let onAbort: (() => void) | undefined;
    try {
      const observed = await Promise.race([
        this.#codexLocalObservation(signal),
        new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(new Error("Codex observation timed out"));
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
        }),
      ]);
      return matchedCodexLocalObservation(observed, this.#now());
    } catch (error: unknown) {
      parent?.throwIfAborted();
      // An unavailable local CLI probe is not an authentication verdict.
      console.warn("[ai-providers] Codex local observation unavailable:", error instanceof Error ? error.name : "UnknownError");
      return UNKNOWN_LOCAL_OBSERVATION;
    } finally { if (onAbort) signal.removeEventListener("abort", onAbort); }
  }

  async #drivers(managedMatrixOnly = false): Promise<AiProviderSnapshotV3["drivers"]> {
    const kernel = AiProviderDriverViewSchema.parse({
      id: "kernel",
      displayName: "Claude SDK",
      kind: "agent_sdk",
      installState: "installed",
      health: "ready",
      capabilities: [...KERNEL_CAPABILITIES],
      setupActions: [],
    });
    if (managedMatrixOnly || !this.#driverInventory) return [kernel];
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("Driver inventory timed out"));
        }, 6_000);
      });
      const discovered = AiProviderDriverViewSchema.array().max(19).parse(
        await Promise.race([this.#driverInventory(controller.signal), deadline]),
      );
      const seen = new Set([kernel.id]);
      const unique = discovered.filter((driver) => {
        if (seen.has(driver.id)) return false;
        seen.add(driver.id);
        return true;
      });
      return [kernel, ...unique];
    } catch (error) {
      console.warn(
        "[ai-providers] Driver inventory unavailable:",
        error instanceof Error ? error.name : "UnknownError",
      );
      return [kernel];
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async #resolveOwnerReadiness(
    sourceId: "owner_anthropic_key" | "owner_anthropic_profile",
    observation: KernelCredentialObservationState,
    kind: "api_key" | "profile",
    now: string,
    refresh: boolean,
    context?: ProviderSnapshotReadOptions["ownerKeyPreflight"],
    parent?: AbortSignal,
  ): Promise<AiProviderReadiness> {
    parent?.throwIfAborted();
    const fallback = readinessForObservation(observation, kind, now);
    if (observation !== "unverified" || !this.#healthProbe) return fallback;
    if (!context && refresh) this.#healthCache.delete(sourceId);
    const cached = context ? undefined : this.#healthCache.get(sourceId);
    if (cached) return cached;

    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => controller.abort();
    parent?.addEventListener("abort", onAbort, { once: true });
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error("Provider readiness deadline exceeded"));
      }, this.#healthTimeoutMs);
    });
    try {
      const result = await Promise.race([
        context ? this.#healthProbe(sourceId, controller.signal, context) : this.#healthProbe(sourceId, controller.signal),
        deadline,
      ]);
      parent?.throwIfAborted();
      const readiness = result === null ? fallback : AiProviderReadinessSchema.parse(result);
      if (!context) this.#healthCache.set(sourceId, readiness);
      return readiness;
    } catch (err) {
      console.warn(
        "[ai-providers] Provider readiness probe failed:",
        err instanceof Error ? err.name : "UnknownError",
      );
      const unavailable: AiProviderReadiness = {
        state: "unavailable",
        checkedAt: now,
        staleAfter: null,
        action: "retry",
        safeReason: controller.signal.aborted ? "timeout" : "unknown",
      };
      if (!context) this.#healthCache.set(sourceId, unavailable);
      return unavailable;
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      parent?.removeEventListener("abort", onAbort);
    }
  }

  async renewNativeObservations(snapshot: AiProviderSnapshotV3, scope: NativeObservationReadScope): Promise<AiProviderSnapshotV3> {
    scope.signal?.throwIfAborted();
    if (!snapshot.nativeHarnessCatalog || !this.#nativeHarnessCatalogReader) return snapshot;
    const nativeHarnessCatalog = await this.#nativeHarnessCatalogReader.renewStale(snapshot.nativeHarnessCatalog, scope);
    return nativeHarnessCatalog === snapshot.nativeHarnessCatalog ? snapshot : { ...snapshot, nativeHarnessCatalog };
  }

  async getSnapshot(options: ProviderSnapshotReadOptions = {}): Promise<AiProviderSnapshotV3> {
    options.signal?.throwIfAborted();
    const canonicalOnly = this.#observationScope?.() === "canonical_matrix" || options.admissionScope === "canonical_matrix";
    const managedMatrixOnly = canonicalOnly || options.admissionScope === "managed_matrix";
    const probeOwner = !managedMatrixOnly && !options.suppressOwnerProbes;
    const snapshotTime = this.#now();
    const now = snapshotTime.toISOString();
    // Aggregate funding can outlive native evidence. Renew within the outer
    // observation budget; discovery and each renewal retain their own caps.
    const nativeScope = {
      signal: options.signal,
      deadline: Math.min(+snapshotTime + FUNDED_AI_READINESS_TIMEOUTS.gatewayObservationMs,
        Number.isFinite(options.nativeObservationDeadline) ? options.nativeObservationDeadline! : Infinity),
      deferRenewal: true,
      includeDisabledOpenCodeDiscovery: options.includeDisabledOpenCodeDiscovery,
    };
    const { credentials, savedModel } = await timeSettingsStage("credential_files", () => this.#credentials.read());
    // These observations are independent. A slow CLI must not serialize the
    // funding and credential checks behind its bounded inventory deadline.
    const [drivers, funded, apiKeyReadiness, profileReadiness, observedNativeCatalog] = await Promise.all([
      timeSettingsStage("harness_detection", () => this.#drivers(managedMatrixOnly)),
      !options.suppressFundedProbes && credentials.matrixIncluded.state === "ready" && this.#fundedReadiness
        ? timeSettingsStage("managed_funding", () => this.#fundedReadiness!.read())
        : undefined,
      !probeOwner ? readinessForObservation(credentials.ownerApiKey.state, "api_key", now) : timeSettingsStage("owner_key_probe", () => this.#resolveOwnerReadiness(
        "owner_anthropic_key", credentials.ownerApiKey.state, "api_key", now, options.refresh === true, options.ownerKeyPreflight, options.signal,
      )),
      !probeOwner ? readinessForObservation(credentials.ownerProfile.state, "profile", now) : timeSettingsStage("owner_profile_probe", () => this.#resolveOwnerReadiness(
        "owner_anthropic_profile", credentials.ownerProfile.state, "profile", now, options.refresh === true,
      )),
      !managedMatrixOnly && this.#nativeHarnessCatalogReader ? timeSettingsStage("native_catalog", () => this.#nativeHarnessCatalogReader!(options.refresh === true, nativeScope)) : undefined,
    ]);
    options.signal?.throwIfAborted();
    // Native discovery can consume more than the local credential probe's
    // five-second TTL. Collect the bounded observation after metadata settles;
    // preserve its original timestamps rather than extending stale evidence.
    const codexNativeKey = !probeOwner ? undefined : await timeSettingsStage("codex_key_probe", async () => this.#codexNativeKeyReadiness?.());
    let codexLocalObservation = !probeOwner ? undefined : await timeSettingsStage("codex_local_identity", () => this.#readCodexLocalObservation(undefined, options.signal));
    options.signal?.throwIfAborted();
    const nativeHarnessCatalog = observedNativeCatalog && this.#nativeHarnessCatalogReader
      ? await timeSettingsStage("catalog_renewal", () => this.#nativeHarnessCatalogReader!.renewStale(observedNativeCatalog, nativeScope)) : observedNativeCatalog;
    options.signal?.throwIfAborted();
    // A slow Hermes renewal can consume the already-read Codex observation.
    // Re-read only that expired exact source within the original remaining budget.
    if (codexLocalObservation?.staleAfter && Date.parse(codexLocalObservation.staleAfter) <= +this.#now()) {
      codexLocalObservation = await this.#readCodexLocalObservation(nativeScope.deadline - +this.#now(), options.signal);
    }
    const codexDriver = drivers.find((driver) => driver.id === "codex");
    // Driver health and CLI login are local observations. Neither proves the
    // selected OpenAI account or model can complete a remote request.
    const codexReadiness: AiProviderReadiness = codexNativeKey ?? (codexDriver?.installState === "installed"
      ? { state: "unknown", checkedAt: now, staleAfter: null, action: "retry", safeReason: "unknown" }
      : readinessForDriver(codexDriver, now));
    const matrixReadiness = funded?.readiness ?? readinessForObservation(
      credentials.matrixIncluded.state === "ready" ? "unverified" : credentials.matrixIncluded.state,
      "matrix",
      now,
    );
    // Platform policy/readiness is the authority for configured Matrix relay
    // models. Extend only existing reviewed descriptors; this adds the relay
    // path without inventing vendor, capabilities, or display metadata.
    const observedMatrixIncludedModelIds = [...new Set([
      ...(funded?.discoverableModelIds ?? []),
      ...(funded?.allowedModelIds ?? []),
    ])];
    const effectiveBedrockModelIds = new Set((funded?.effectiveBedrockModelIds ?? funded?.upstreamPreference?.effectiveBedrockModelIds ?? [])
      .map((modelId) => modelId.replace(/^anthropic\//, "")));
    const canInspectUpstreams = funded?.upstreamPreference !== undefined;
    const catalog = buildBundledModelCatalog(observedMatrixIncludedModelIds,
      new Set(observedMatrixIncludedModelIds.filter(modelId => effectiveBedrockModelIds.has(modelId))), canInspectUpstreams)
      .filter(model => !isFundedCloudflarePreviewModel(model.id)
        || isFundedCloudflarePreviewCohortModel(model.id) && observedMatrixIncludedModelIds.includes(model.id));
    // A Bedrock-only readiness receipt limits customer discovery. An entitled developer may
    // inspect other configured routes, with eligibility still limited to ready models.
    if (funded?.readiness.state === "ready" && !canInspectUpstreams && funded.effectiveBedrockModelIds?.length
      && funded.allowedModelIds.length > 0 && funded.allowedModelIds.every(id => effectiveBedrockModelIds.has(id))) {
      for (const model of catalog) {
        if (effectiveBedrockModelIds.has(model.id)) continue;
        model.dataPolicies = model.dataPolicies.filter(policy => policy.route !== "matrix_relay");
        model.eligibleAccessSourceIds = model.dataPolicies.map(policy => policy.accessSourceId);
      }
    }
    const observeFundedSource = (sourceId: string) => fundedSourceObservation(
      eligibleModelsForSource(sourceId, catalog).map(model => model.id), matrixReadiness, funded,
    );
    const fundedSources = {
      matrix_cloudflare: observeFundedSource("matrix_cloudflare"),
      matrix_included: observeFundedSource("matrix_included"),
    };
    const previewSources = FUNDED_PREVIEW_CHAT_ROUTES.flatMap(({ sourceId, vendor }) => {
      const { eligibleModelIds, discoverableModelIds, readiness } = observeFundedSource(sourceId);
      return discoverableModelIds.length === 0 ? [] : [sourceFromReadiness({
        id: sourceId, displayName: "Matrix AI", fundingKind: "matrix_included", vendor, accountLabel: "Included",
        eligibleModelIds, discoverableModelIds, policyVersion: AI_PROVIDER_CATALOG_VERSION,
      }, readiness)];
    });
    const { eligibleModelIds: bedrockEligible, discoverableModelIds: bedrockDiscoverable, readiness: bedrockReadiness } =
      observeFundedSource(MATRIX_BEDROCK_SOURCE_ID);

    const accessSources: AiAccessSourceView[] = [
      sourceFromReadiness({
        id: "matrix_cloudflare", displayName: "Matrix AI", fundingKind: "matrix_included",
        vendor: "cloudflare", accountLabel: "Included",
        eligibleModelIds: fundedSources.matrix_cloudflare.eligibleModelIds,
        discoverableModelIds: fundedSources.matrix_cloudflare.discoverableModelIds,
        policyVersion: AI_PROVIDER_CATALOG_VERSION,
      }, fundedSources.matrix_cloudflare.readiness),
      ...previewSources,
      ...(bedrockDiscoverable.length === 0 ? [] : [sourceFromReadiness({
        id: MATRIX_BEDROCK_SOURCE_ID, displayName: "Matrix AI", fundingKind: "matrix_included", vendor: "amazon",
        accountLabel: "Included", eligibleModelIds: bedrockEligible, discoverableModelIds: bedrockDiscoverable,
        policyVersion: AI_PROVIDER_CATALOG_VERSION,
      }, bedrockReadiness)]),
      sourceFromReadiness({
        id: "matrix_included",
        displayName: "Matrix AI",
        fundingKind: "matrix_included",
        vendor: "anthropic",
        accountLabel: "Included",
        eligibleModelIds: fundedSources.matrix_included.eligibleModelIds,
        discoverableModelIds: fundedSources.matrix_included.discoverableModelIds,
        policyVersion: AI_PROVIDER_CATALOG_VERSION,
      }, fundedSources.matrix_included.readiness),
      sourceFromReadiness({
        id: "owner_anthropic_key",
        displayName: "Anthropic API key",
        fundingKind: "owner_api_key",
        vendor: "anthropic",
        accountLabel: null,
        eligibleModelIds: eligibleModelsForSource("owner_anthropic_key", catalog).map((model) => model.id),
        ...(credentials.ownerApiKey.credentialGeneration
          ? { credentialGeneration: credentials.ownerApiKey.credentialGeneration }
          : {}),
        policyVersion: AI_PROVIDER_CATALOG_VERSION,
      }, apiKeyReadiness),
      sourceFromReadiness({
        id: "owner_anthropic_profile",
        displayName: "Anthropic account",
        fundingKind: "owner_account",
        vendor: "anthropic",
        accountLabel: null,
        eligibleModelIds: eligibleModelsForSource("owner_anthropic_profile", catalog).map((model) => model.id),
        policyVersion: AI_PROVIDER_CATALOG_VERSION,
      }, profileReadiness),
      sourceFromReadiness({
        id: "owner_openrouter",
        displayName: "OpenRouter account",
        fundingKind: "owner_account",
        vendor: "openrouter",
        accountLabel: null,
        eligibleModelIds: [],
        policyVersion: AI_PROVIDER_CATALOG_VERSION,
      }, readinessForObservation("setup_required", "profile", now)),
      sourceFromReadiness({
        id: "owner_openai_profile",
        displayName: codexNativeKey ? "OpenAI API key" : "Codex account",
        fundingKind: codexNativeKey ? "owner_api_key" : "owner_account",
        vendor: "openai",
        accountLabel: codexNativeKey ? "API key" : "Codex",
        eligibleModelIds: [...OWNER_OPENAI_MODEL_IDS],
        policyVersion: AI_PROVIDER_CATALOG_VERSION,
      }, codexReadiness),
    ];
    if (codexLocalObservation && !codexNativeKey) {
      accessSources[accessSources.length - 1] = {
        ...accessSources[accessSources.length - 1]!, localObservation: codexLocalObservation,
      };
    }

    const selectedOwnerReadiness = credentials.selectedMode === "api_key"
      ? apiKeyReadiness
      : credentials.selectedMode === "claude_login"
        ? profileReadiness
        : readinessForObservation("setup_required", "profile", now);
    const accounts: AiProviderAccountView[] = [
      accountReadinessFromSource(
        selectedOwnerReadiness,
        credentials.selectedMode === "api_key"
          ? "api_key"
          : credentials.selectedMode === "claude_login"
            ? "provider_profile"
            : null,
      ),
      {
        id: "owner_openrouter",
        vendor: "openrouter",
        authMethod: null,
        accountLabel: null,
        ...readinessForObservation("setup_required", "profile", now),
      },
      {
        id: "owner_codex",
        vendor: "openai",
        authMethod: codexNativeKey ? "api_key" : codexReadiness.state === "setup_required" ? null : "provider_profile",
        accountLabel: codexNativeKey ? "OpenAI API key" : "Codex",
        ...codexReadiness,
      },
    ];

    const nativeClaudeProfile = this.#exposeClaudeProfileAccount && !managedMatrixOnly
      && drivers.some(driver => driver.id === "claude_code" && driver.installState === "installed");
    if (nativeClaudeProfile) accounts.push({ id: "owner_claude_profile", vendor: "anthropic",
      authMethod: "provider_profile", accountLabel: "Claude account", ...readinessForObservation("unverified", "profile", now) });

    const kernelInstances = accessSources
      .filter((source) => source.vendor === "anthropic")
      .map((source) => {
        const sourceModels = eligibleModelsForSource(source.id, catalog)
          .filter((model) => source.eligibleModelIds.includes(model.id))
          // The Claude SDK speaks Anthropic Messages. Bedrock is exposed only
          // by the relay's OpenAI-compatible endpoint and remains available to Matrix Pi.
          .filter((model) => source.id !== "matrix_included" || !effectiveBedrockModelIds.has(model.id));
        // A persisted selection is an explicit route request. If the selected
        // access source cannot serve it, fail closed instead of silently
        // replacing it with a cheaper or differently governed model.
        const configuredModel = savedModel !== null
          ? sourceModels.some((model) => model.id === savedModel)
            ? savedModel
            : null
          : sourceModels.some((model) => model.id === KERNEL_DEFAULTS.model)
              ? KERNEL_DEFAULTS.model
              : sourceModels[0]?.id ?? null;
        return {
          id: `kernel_${source.id}`,
          driverId: "kernel",
          vendor: "anthropic" as const,
          accountId: source.id === "matrix_included" ? null : "owner_anthropic",
          accessSourceId: source.id,
          label: source.displayName,
          readiness: {
            state: source.state,
            checkedAt: source.checkedAt,
            staleAfter: source.staleAfter,
            action: source.action,
            safeReason: source.safeReason,
          },
          capabilitySnapshot: [...KERNEL_CAPABILITIES],
          modelIds: sourceModels.map((model) => model.id),
          defaultModelId: source.state === "ready" ? configuredModel : null,
          catalogVersion: AI_PROVIDER_CATALOG_VERSION,
        };
      });
    const codexInstance = {
      id: "codex_owner_openai_profile",
      driverId: "codex",
      vendor: "openai" as const,
      accountId: "owner_codex",
      accessSourceId: "owner_openai_profile",
      label: "Codex",
      readiness: codexReadiness,
      capabilitySnapshot: codexDriver?.capabilities ?? ["tools", "resume", "reasoning"],
      modelIds: [...OWNER_OPENAI_MODEL_IDS],
      defaultModelId: codexReadiness.state === "ready" ? OWNER_OPENAI_MODEL_IDS[0] : null,
      catalogVersion: AI_PROVIDER_CATALOG_VERSION,
    };
    if (nativeClaudeProfile) {
      const original = accessSources.find(source => source.id === "owner_anthropic_profile")!;
      accessSources.push({ ...original, id: "owner_claude_profile", displayName: "Claude account", accountLabel: "Claude account" });
      for (const model of catalog) {
        if (!model.eligibleAccessSourceIds.includes(original.id)) continue;
        model.eligibleAccessSourceIds.push("owner_claude_profile");
        model.dataPolicies.push({ accessSourceId: "owner_claude_profile", route: "owner_direct", disclosureKey: "owner-direct-anthropic" });
      }
    }
    const instances = [
      ...kernelInstances,
      ...(codexDriver ? [codexInstance] : []),
      ...(nativeClaudeProfile ? [{ ...kernelInstances.find(instance => instance.accessSourceId === "owner_anthropic_profile")!,
        id: "claude_code_owner_profile", driverId: "claude_code", accountId: "owner_claude_profile", accessSourceId: "owner_claude_profile",
        label: "Claude account" }] : []),
    ];

    const selectedInstance = instances.find(
      (instance) => instance.accessSourceId === credentials.selectedAccessSourceId,
    );
    const active = selectedInstance?.readiness.state === "ready"
      && selectedInstance.defaultModelId !== null
      ? {
          providerInstanceId: selectedInstance.id,
          accessSourceId: selectedInstance.accessSourceId,
          modelId: selectedInstance.defaultModelId,
        }
      : { providerInstanceId: null, accessSourceId: null, modelId: null };

    const matrixOpenAiConnection = canonicalOnly ? undefined : await timeSettingsStage("matrix_openai_connection", async () => this.#matrixOpenAiConnection?.());
    const matrixAnthropicConnection = canonicalOnly ? undefined : await timeSettingsStage("matrix_anthropic_connection", async () => this.#matrixAnthropicConnection?.());
    options.signal?.throwIfAborted();
    const snapshot = AiProviderSnapshotV3Schema.parse({
      contractVersion: 3,
      ...(matrixOpenAiConnection ? { matrixOpenAiConnection } : {}),
      ...(matrixAnthropicConnection ? { matrixAnthropicConnection } : {}),
      ...(nativeHarnessCatalog ? { nativeHarnessCatalog } : {}),
      ...(funded?.upstreamPreference ? { upstreamPreference: funded.upstreamPreference } : {}),
      revision: 0,
      refreshedAt: now,
      accessSources,
      accounts,
      drivers,
      instances,
      models: catalog,
      active,
    });
    // Observe after other bounded discovery so those waits do not age peer truth.
    this.#observationScope?.();
    if (managedMatrixOnly) return snapshot;
    const plan = await timeSettingsStage("subscription_plan", () => this.#readChatGptPlanObservation(options.signal));
    options.signal?.throwIfAborted();
    return projectChatGptPlanSnapshot(snapshot, plan, this.#now());
  }

  close(): void {
    if (this.#ownsHealthCache) this.#healthCache.close();
  }
}
