import { createRelayTerminalRecorder } from "./funded-relay-terminal-outcome.js";
import { customerAuthorizationMatches, customerExactFinalization, postpaidAuthorizationMatches } from "./funded-relay-postpaid.js";
import { createRelayRequestDrain, RELAY_SHUTDOWN_TIMEOUT_MS } from "./funded-relay-lifecycle.js";
import { createFundedPricingRegistry } from "./funded-relay-pricing-registry.js";
import { createGenerationIdentityReader, identitiesMatch } from "./funded-relay-generation-identity.js";
import type { FundedPricingReviews } from "./funded-pricing-review.js";
import { coalesceQualifiedResponse } from './funded-qualified-stream.js';
import { createQualifiedFundedRoute, isQualifiedFundedCredential } from './funded-qualified-route.js';
import { snapshotFundedRelayConfig, type ManagedRouteControlConfig } from './managed-route-control-config.js';
import { createHmac, randomUUID } from "node:crypto";
import {
  FundedAiClaimKeySchema,
  FUNDED_AI_PINNED_BEDROCK_VERSION,
  isFundedCloudflarePreviewCohortModel,
  isFundedCloudflarePreviewModel,
  isFundedThirdPartyPreviewModel,
  matchesFundedCloudflarePreviewBinding,
  isManagedFundedOpenAiModel,
  isManagedWorkersAiModel,
  FundedAiPolicyCheckRequestSchema,
  JEV_MODEL_ID,
  type FundedAiFinalizationRequest,
  type FundedAiIdentity,
} from "@matrix-os/contracts";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { isFundedProxyApiKey } from "./auth.js";
import {
  assertBedrockInputWithinRoute,
  bedrockRouteProvenance,
  BedrockUpstreamError,
} from "./funded-bedrock-upstream.js";
import {
  estimateBedrockWorstCaseMicrousd,
  isBedrockPricingCurrent,
  priceBedrockUsageMicrousd,
} from "./funded-bedrock-route.js";
import { createBedrockRouteRegistry, type BedrockRouteRegistry } from "./funded-bedrock-route-registry.js";
import { AdmissionController, type AdmissionLease } from "./funded-relay-admission.js";
import { refundFundedCapacityAttempt } from "./funded-relay-capacity.js";
import { COUNT_TOKENS_BODY_LIMIT_BYTES, fundedCloudflarePreviewUpstream,
  type FundedRelayConfig } from "./funded-relay-config.js";
import {
  cloudflareJevTarget,
  normalizeFundedJevEvaluationResponse,
  reviewedJevPricing,
  serializeFundedJevEvaluationRequest,
} from "./funded-relay-evaluation.js";
import { JEV_READINESS_PATH, jevProbeControlAuthorized, fixedJevProbeRequest, assertJevProbeSettlement } from "./funded-relay-jev-probe.js";
import { estimateWorstCaseMicrousd, isFundedModelPriceCurrent, mapFundedModel, maximumFundedInputTokens } from "./funded-relay-model.js";
import { serializeFundedOpenAiRequest, workersAiTarget } from "./funded-relay-openai-request.js";
import { normalizeWorkersAiResponse } from "./funded-relay-workers-response.js";
import {
  createFundedPlatformClient,
  FundedControlPlaneError, FundedDailyLimitError, fundedBusyResponse,
  type FundedPlatformClient,
} from "./funded-relay-platform-client.js";
import {
  assertFundedSystemMessageBeta,
  resolveRequestedBetas,
  serializeCountTokensRequest,
  serializeFundedRequest,
  type FundedRequest,
} from "./funded-relay-request.js";
import { classifyFundedUpstreamRejection } from "./funded-relay-rejection.js";
import { SettlementRetryQueue } from "./funded-relay-settlement-queue.js";
import { boundedBody, safeUpstreamHeaders } from "./funded-relay-stream.js";
import { createFundedUsageTracker, type FundedFinalization } from "./funded-relay-usage.js";
import type { FundedGenerationUpstream, FundedUpstreamProvenance } from "./funded-relay-upstream.js";

const MESSAGES_PATH = "/v1/messages";
const COUNT_TOKENS_PATH = "/v1/messages/count_tokens";
const CHAT_COMPLETIONS_PATH = "/v1/chat/completions";
const EVALUATE_PATH = "/v1/evaluate";
const CLAUDE_CODE_BETA_QUERY = "?beta=true";
const CountTokensResponseSchema = z.object({
  input_tokens: z.number().int().nonnegative().max(10_000_000),
}).strict();
const SAFE_DIAGNOSTIC_KEY = /^[a-zA-Z0-9_-]{1,64}$/;
const SENSITIVE_DIAGNOSTIC_KEY = /(authorization|cookie|password|secret|token|api.?key)/i;

interface FundedRelayDependencies extends FundedRelayConfig {
  fetch?: typeof fetch;
  now?: () => Date;
  requestIdFactory?: () => string;
  platformClient?: FundedPlatformClient;
  managedRouteControl?: ManagedRouteControlConfig;
  bedrockUpstream?: FundedGenerationUpstream;
  bedrockRegistry?: BedrockRouteRegistry;
}

interface ActiveRequestState {
  controller: AbortController;
  globalLease: AdmissionLease;
  lifetimeSignal: AbortSignal;
  resourceLease: AdmissionLease | null;
  handedOff: boolean;
}

export interface FundedRelay {
  pricingReviewsFor(modelId: string, signal: AbortSignal): Promise<FundedPricingReviews | null>;
  register(app: Hono): void;
  close(signal?: AbortSignal): Promise<boolean>;
}

function safeDiagnosticKey(key: string): string {
  return SAFE_DIAGNOSTIC_KEY.test(key) && !SENSITIVE_DIAGNOSTIC_KEY.test(key)
    ? key
    : "<redacted>";
}

function requestRejectionDiagnostic(error: unknown): {
  errorName: string;
  issues?: Array<{ code: string; path: string; keys?: string[] }>;
} {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  if (!(error instanceof z.ZodError)) return { errorName };
  return {
    errorName,
    issues: error.issues.slice(0, 16).map((issue) => ({
      code: issue.code,
      path: issue.path.map(String).join(".") || "<root>",
      ...(issue.code === "unrecognized_keys"
        ? { keys: issue.keys.slice(0, 16).map(safeDiagnosticKey) }
        : {}),
    })),
  };
}

function opaqueRef(secret: string, domain: string, value: string): string {
  return createHmac("sha256", secret).update(`${domain}:${value}`).digest("base64url");
}

function runtimeAdmissionRef(identity: FundedAiIdentity, secret: string): string {
  return opaqueRef(secret, "admission-runtime", `${identity.ownerId}:${identity.machineId}:${identity.runtimeSlot}`);
}

function cloudflareMetadata(input: {
  identity: FundedAiIdentity;
  canonicalModelId: string;
  requestId: string;
  secret: string;
}): Record<string, string> {
  return {
    access_source: "matrix_funded",
    matrix_user_ref: opaqueRef(input.secret, "owner", input.identity.ownerId),
    model_ref: opaqueRef(input.secret, "model", input.canonicalModelId),
    run_ref: opaqueRef(input.secret, "run", input.requestId),
    runtime_ref: opaqueRef(
      input.secret,
      "runtime",
      `${input.identity.machineId}:${input.identity.runtimeSlot}`,
    ),
  };
}

function errorResponse(
  c: Context,
  status: 400 | 401 | 403 | 404 | 413 | 415 | 429 | 502 | 503 | 504,
  type: string,
  message: string,
): Response {
  return c.json({ type: "error", error: { type, message } }, status);
}

/** Gateway turn identity for interactive priority ordering; invalid values are ignored, never forwarded upstream. */
function fundedClaimKey(c: Context): string | undefined {
  const parsed = FundedAiClaimKeySchema.safeParse(c.req.header("x-matrix-funded-claim-key"));
  return parsed.success ? parsed.data : undefined;
}

/** A 429 that should not be retried soon: per-minute windows and provider throttling. */
function rateLimited(c: Context): Response {
  return errorResponse(c, 429, "rate_limit_error", "AI capacity is temporarily limited");
}

/**
 * A concurrency refusal before any upstream call or after releasing the
 * reservation untouched. The slot frees when another request finishes, so the
 * reason header tells the gateway a short retry is safe and cannot duplicate
 * work. Per-minute rate limits and upstream provider 429s never carry it.
 */
function capacityLimited(c: Context): Response {
  const response = errorResponse(c, 429, "rate_limit_error", "AI capacity is temporarily limited");
  response.headers.set("x-matrix-funded-reason", "slot_busy");
  return response;
}

function jevNotStarted(response: Response): Response {
  response.headers.set("x-matrix-jev-dispatch", "not-started");
  return response;
}

function controlPlaneError(c: Context, error: unknown): Response {
  if (error instanceof FundedControlPlaneError) {
    if (error.status === 401) return errorResponse(c, 401, "authentication_error", "Unauthorized");
    if (error.status === 402 || error.status === 403) {
      const response = errorResponse(c, 403, "permission_error", "Matrix-funded AI is unavailable");
      if (error.fundingReason) response.headers.set("x-matrix-funded-error", error.fundingReason);
      return response;
    }
    if (error.status === 429) {
      if (error instanceof FundedDailyLimitError) return error.toResponse();
      const response = errorResponse(c, 429, "rate_limit_error", "AI capacity is temporarily limited");
      // Waiting-state hint for the gateway; correctness never depends on it.
      if (error.priorityReason) response.headers.set("x-matrix-funded-reason", error.priorityReason);
      return response;
    }
    if (error.status === 503 && error.busy) return fundedBusyResponse(error.busy);
  }
  const errorName = error instanceof Error ? error.name : "UnknownError";
  console.warn("[proxy] Funded AI control request failed", { errorName });
  return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    await response.body?.cancel("response limit exceeded");
    throw new Error("AI response exceeded the configured limit");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let output = "";
  let seen = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      seen += value.byteLength;
      if (seen > maxBytes) {
        await reader.cancel("response limit exceeded");
        throw new Error("AI response exceeded the configured limit");
      }
      output += decoder.decode(value, { stream: true });
    }
    output += decoder.decode();
    return output;
  } finally {
    reader.releaseLock();
  }
}

function cloudflareHeaders(input: {
  anthropicBeta: string | null;
  gatewayToken: string;
  metadata: Record<string, string>;
}): Headers {
  const headers = new Headers({
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
    "cf-aig-authorization": `Bearer ${input.gatewayToken}`,
    "cf-aig-skip-cache": "true",
    "cf-aig-collect-log-payload": "false",
    "cf-aig-zdr": "true",
    "cf-aig-metadata": JSON.stringify(input.metadata),
  });
  if (input.anthropicBeta) headers.set("anthropic-beta", input.anthropicBeta);
  return headers;
}

function rateLimitHeader(response: Response, name: string): number | undefined {
  const value = response.headers.get(name);
  return value && /^\d{1,12}$/.test(value) ? Number(value) : undefined;
}

function fundedCredential(c: Context): string {
  const key = c.req.header("x-api-key") ?? "";
  const bearer = /^Bearer (\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
  // Any qualified prefix selects the fail-closed boundary; conflicting headers cannot downgrade it.
  if (isQualifiedFundedCredential(key) || isQualifiedFundedCredential(bearer)) {
    if (key && bearer && key !== bearer) return 'sk-matrix-google-funded-invalid';
    return isQualifiedFundedCredential(key) ? key : bearer;
  }
  if (isFundedProxyApiKey(key)) return key;
  return isFundedProxyApiKey(bearer) ? bearer : key;
}

function createDisabledRelay(): FundedRelay {
  return {
    pricingReviewsFor: async () => null,
    register(app) {
      app.all("/v1/*", async (c, next) => {
        if (!(isFundedProxyApiKey(fundedCredential(c)) || isQualifiedFundedCredential(fundedCredential(c)))) return next();
        return errorResponse(c, 403, "permission_error", "Matrix-funded AI is disabled");
      });
    },
    async close() {
      // Disabled relays own no resources.
      return true;
    },
  };
}

export function createFundedRelay(dependencies: FundedRelayDependencies | null): FundedRelay {
  if (!dependencies) return createDisabledRelay();
  const { fetch: providedFetch, now: providedNow, requestIdFactory: providedIds, platformClient: providedPlatform,
    bedrockUpstream: providedBedrock, bedrockRegistry: providedRegistry, managedRouteControl, ...input } = dependencies;
  const config = { ...(managedRouteControl ? snapshotFundedRelayConfig(input) : input), fetch: providedFetch, now: providedNow, requestIdFactory: providedIds, platformClient: providedPlatform };
  const fetchImpl = config.fetch ?? fetch;
  const now = config.now ?? (() => new Date());
  const requestIdFactory = config.requestIdFactory ?? randomUUID;
  const qualifiedRoute = createQualifiedFundedRoute({ config, settings: managedRouteControl, fetch: fetchImpl, now, releaseRejected: releaseBeforeStart });
  const admission = new AdmissionController(config, () => now().getTime());
  const createControlClient = () => createFundedPlatformClient({ ...config, fetch: fetchImpl });
  const registryClient = config.pricingRegistryEnabled ? createControlClient() : undefined;
  const platform = config.platformClient ?? registryClient ?? createControlClient();
  const readGenerationIdentity = createGenerationIdentityReader({ platform, now, secret: config.metadataSecret });
  const bedrockRegistry = providedRegistry ?? createBedrockRouteRegistry(config, providedBedrock);
  const shutdown = new AbortController();
  const pricingShutdown = new AbortController();
  const pricingRegistry = registryClient && createFundedPricingRegistry({
    readPricingReviews: registryClient.readPricingReviews,
    reportPricingRouteFailure: registryClient.reportPricingRouteFailure,
    now, shutdown: pricingShutdown.signal,
    reportPaymentFailure: config.cloudflarePreview !== undefined,
  });
  async function pricingReviewsFor(modelId: string, signal: AbortSignal): Promise<FundedPricingReviews | null> {
    if (!pricingRegistry) return config.pricingReviews ?? [];
    const review = await pricingRegistry.read(modelId, signal);
    return review ? [review] : null;
  }
  let closing = false;
  let terminalComplete = true;
  let closeResult: Promise<boolean> | undefined;
  const controlSignal = () => AbortSignal.any([AbortSignal.timeout(config.platformTimeoutMs), shutdown.signal]);
  const settlementQueue = new SettlementRetryQueue({
    capacity: config.settlementQueueCapacity,
    batchSize: config.settlementBatchSize,
    ttlMs: config.settlementTtlMs,
    retryIntervalMs: config.settlementRetryIntervalMs,
    now: () => now().getTime(),
    finalize: (task) => platform.finalize(task, controlSignal()),
    terminal: (task) => platform.terminal(task, controlSignal()),
  });
  const activeRequests = createRelayRequestDrain();
  const requestStates = new WeakMap<Context, ActiveRequestState>();

  async function releaseBeforeStart(
    reservationId: string,
    tokenId: string,
  ): Promise<boolean> {
    try {
      const released = await platform.release(
        { reservationId, tokenId, reason: "pre_upstream_failure" },
        controlSignal(),
      );
      return released.reservationId === reservationId && released.tokenId === tokenId
        && released.status === "released" && released.reason === "pre_upstream_failure";
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.warn("[proxy] Funded AI pre-start release failed", { errorName });
      return false;
    }
  }

  async function countTokens(input: {
    requestBody: string;
    headers: Headers;
    signal: AbortSignal;
  }): Promise<{ response: Response; inputTokens: number }> {
    const response = await fetchImpl(`${config.gatewayBaseUrl}${COUNT_TOKENS_PATH}`, {
      method: "POST",
      headers: input.headers,
      body: input.requestBody,
      redirect: "error",
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(config.countTokensTimeoutMs)]),
    });
    const text = await readBoundedText(response, config.maxControlResponseBytes);
    if (!response.ok) {
      if (response.status === 429) throw new FundedControlPlaneError(429);
      throw new Error("AI token counting failed");
    }
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error("AI token count response was invalid");
      throw error;
    }
    const parsed = CountTokensResponseSchema.parse(value);
    return {
      response: new Response(JSON.stringify(parsed), { status: 200, headers: safeUpstreamHeaders(response) }),
      inputTokens: parsed.input_tokens,
    };
  }

  async function handle(c: Context, state: ActiveRequestState): Promise<Response> {
    let parsedBody: FundedRequest | ReturnType<typeof serializeFundedOpenAiRequest>["request"];
    let requestBody: string;
    let anthropicBeta: string | null;
    let model: ReturnType<typeof mapFundedModel>;
    let cloudflareModel: ReturnType<typeof mapFundedModel> | null = null;
    const isOpenAi = c.req.path === CHAT_COMPLETIONS_PATH;
    let bedrockCandidate: ReturnType<typeof bedrockRegistry.get>;
    const credential = fundedCredential(c);
    const hasQualifiedCredential = isQualifiedFundedCredential(credential);
    const requestSearch = new URL(c.req.url).search;
    try {
      const body: unknown = JSON.parse(await c.req.text());
      // Provider V3 exposes the canonical vendor model without its vendor
      // prefix, while the relay route may use a private client alias. Accept
      // only those three exact, configuration-bound spellings and normalize
      // to the private client ID before provider dispatch.
      const serialized = isOpenAi
        ? serializeFundedOpenAiRequest(body, bedrockRegistry.aliases)
        : serializeFundedRequest(body);
      parsedBody = serialized.request;
      requestBody = serialized.body;
      anthropicBeta = resolveRequestedBetas(c.req.header("anthropic-beta"), config.allowedBetas);
      if (!isOpenAi) assertFundedSystemMessageBeta(parsedBody as FundedRequest, anthropicBeta);
      bedrockCandidate = isOpenAi && !hasQualifiedCredential ? bedrockRegistry.get(parsedBody.model) : undefined;
      if (bedrockCandidate && parsedBody.stream !== true) {
        throw new Error("Bedrock funded requests require streaming");
      }
      try { cloudflareModel = mapFundedModel(parsedBody.model); }
      catch (error) { if (!bedrockCandidate) throw error; }
      model = bedrockCandidate
        ? { nativeModelId: bedrockCandidate.route.clientModelId, canonicalModelId: bedrockCandidate.route.canonicalModelId }
        : cloudflareModel!;
      if ((isManagedFundedOpenAiModel(model.nativeModelId) || bedrockCandidate !== undefined) !== isOpenAi) {
        throw new Error("Unsupported funded AI model");
      }
    } catch (error) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      if (error instanceof Error && error.message === "Unsupported funded AI model") {
        return errorResponse(c, 403, "permission_error", "This model is not enabled");
      }
      console.warn("[proxy] Funded AI request rejected", requestRejectionDiagnostic(error));
      return errorResponse(c, 400, "invalid_request_error", "Invalid AI request");
    }
    if (c.req.path === MESSAGES_PATH && parsedBody.max_tokens === undefined) {
      return errorResponse(c, 400, "invalid_request_error", "Invalid AI request");
    }
    const preview = config.cloudflarePreview;
    if (isFundedThirdPartyPreviewModel(model.nativeModelId)
      || preview && !isFundedCloudflarePreviewCohortModel(model.nativeModelId)) {
      return errorResponse(c, 403, "permission_error", "This model is not enabled");
    }
    if (isOpenAi && config.reservationMode !== "usage") {
      return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
    }

    let qualified: ReturnType<typeof qualifiedRoute> | undefined;
    if (hasQualifiedCredential) {
      try { qualified = qualifiedRoute(credential, model.canonicalModelId); }
      catch (error) { return controlPlaneError(c, error); }
    }
    const checkInput = FundedAiPolicyCheckRequestSchema.safeParse({
      credential,
      modelId: model.canonicalModelId,
      ...(bedrockCandidate ? { upstreamSelectionVersion: FUNDED_AI_PINNED_BEDROCK_VERSION } : {}),
    });
    if (!qualified && !checkInput.success) return errorResponse(c, 401, "authentication_error", "Unauthorized");
    // Reuse identity only when no upstream request can precede live admission.
    const boundsInputTokens = c.req.path !== COUNT_TOKENS_PATH && (isOpenAi || config.reservationMode === "usage");
    let checked: Awaited<ReturnType<typeof readGenerationIdentity>>;
    try {
      checked = qualified
        ? await qualified.check(state.lifetimeSignal)
        : await readGenerationIdentity(checkInput.data!, state.lifetimeSignal, boundsInputTokens && !bedrockCandidate);
    } catch (error) {
      return controlPlaneError(c, error);
    }
    const supportsUpstreamSelection = checked.upstreamSelectionVersion !== undefined;
    const bedrockSelection = checked.upstreamSelection?.upstream === "aws_bedrock" ? checked.upstreamSelection : undefined;
    if (bedrockCandidate && bedrockSelection
      && (checked.upstreamSelectionVersion !== FUNDED_AI_PINNED_BEDROCK_VERSION
        || bedrockSelection.bedrockRouteFingerprint !== bedrockCandidate.fingerprint)) {
      return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
    }
    const bedrock = bedrockSelection ? bedrockCandidate : undefined;
    const isBedrock = bedrock !== undefined;
    if (bedrockCandidate && !isBedrock) {
      if (!cloudflareModel || cloudflareModel.canonicalModelId !== model.canonicalModelId) {
        return errorResponse(c, 403, "permission_error", "This model is not enabled");
      }
      // The OpenAI-compatible endpoint can fall back only to models served by
      // Workers AI. Anthropic models require the Messages endpoint, so fail
      // closed before reserving funds when a stale Bedrock selection resolves
      // to Cloudflare between catalog discovery and dispatch.
      if (!isManagedWorkersAiModel(cloudflareModel.nativeModelId)) {
        return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
      }
      model = cloudflareModel;
    }
    if (isBedrock) {
      try {
        parsedBody = {
          ...parsedBody as ReturnType<typeof serializeFundedOpenAiRequest>["request"],
          model: bedrock.route.clientModelId,
        };
        // Validate provider translation and its conservative input ceiling
        // only after the platform has bound this request to Bedrock, but still
        // before an owner hold is reserved or a request is started.
        assertBedrockInputWithinRoute(
          parsedBody as ReturnType<typeof serializeFundedOpenAiRequest>["request"],
          bedrock.route,
        );
      } catch (error) {
        console.warn("[proxy] Funded AI request rejected", requestRejectionDiagnostic(error));
        return errorResponse(c, 400, "invalid_request_error", "Invalid AI request");
      }
    }
    const isPreviewModel = isFundedCloudflarePreviewModel(model.nativeModelId);
    const openAiRouteConfigured = isBedrock
      || (isPreviewModel ? preview !== undefined : config.workersAiToken !== undefined);
    if (isOpenAi && !openAiRouteConfigured) {
      return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
    }
    const { identity } = checked;
    if (preview && !matchesFundedCloudflarePreviewBinding(preview, identity)) {
      return errorResponse(c, 403, "permission_error", "This model is not enabled");
    }
    const reviews = !isBedrock && pricingRegistry
      ? await pricingReviewsFor(model.canonicalModelId, state.lifetimeSignal) : config.pricingReviews;
    if (reviews === null) return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");

    let previewUpstream: { target: string; headers: Headers } | undefined;
    try {
      if (preview) previewUpstream = fundedCloudflarePreviewUpstream(preview, model.nativeModelId);
    } catch (error) {
      console.warn("[proxy] Funded Preview credential unavailable", { errorName: error instanceof Error ? error.name : "UnknownError" });
      return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
    }
    const runtimeRef = runtimeAdmissionRef(identity, config.metadataSecret);
    const runtimeAttempt = admission.beginRuntimeAttempt(runtimeRef);
    if (!runtimeAttempt) {
      return rateLimited(c);
    }
    const requestId = requestIdFactory();
    const upstreamHeaders = previewUpstream?.headers ?? cloudflareHeaders({
      anthropicBeta,
      gatewayToken: config.gatewayToken,
      metadata: cloudflareMetadata({
        identity,
        canonicalModelId: model.canonicalModelId,
        requestId,
        secret: config.metadataSecret,
      }),
    });
    if (isOpenAi && !isBedrock && !previewUpstream) {
      upstreamHeaders.delete("anthropic-version");
      upstreamHeaders.delete("anthropic-beta");
      upstreamHeaders.delete("cf-aig-authorization");
      upstreamHeaders.set("authorization", `Bearer ${config.workersAiToken!}`);
      upstreamHeaders.set("cf-aig-gateway-id", workersAiTarget(config.gatewayBaseUrl).gatewayId);
    }

    let inputTokens: number;
    try {
      if (boundsInputTokens) {
        // Bound provider liability without requiring an unavailable tokenizer.
        // This is not an observed count and never substitutes for actual usage.
        inputTokens = isBedrock ? bedrock.route.maxInputTokens : maximumFundedInputTokens(model.canonicalModelId);
      } else {
        const counted = await countTokens({
          requestBody: serializeCountTokensRequest(parsedBody as FundedRequest),
          headers: upstreamHeaders,
          signal: state.lifetimeSignal,
        });
        // Never present a reservation ceiling as an actual token count.
        if (c.req.path === COUNT_TOKENS_PATH) return counted.response;
        inputTokens = counted.inputTokens;
      }
    } catch (error) {
      if (state.lifetimeSignal.aborted || (error instanceof DOMException && error.name === "TimeoutError")) {
        return errorResponse(c, 504, "timeout_error", "AI access timed out");
      }
      // Provider throttling on token counting is not an owner slot wait.
      if (error instanceof FundedControlPlaneError && error.status === 429) {
        return rateLimited(c);
      }
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.warn("[proxy] Funded AI token counting failed", { errorName });
      return errorResponse(c, 502, "api_error", "AI access is temporarily unavailable");
    }

    let estimate: ReturnType<typeof estimateWorstCaseMicrousd>;
    try {
      estimate = isBedrock
        ? estimateBedrockWorstCaseMicrousd({
          route: bedrock.route, inputTokens, maxOutputTokens: parsedBody.max_tokens!, now: now(),
        })
        : estimateWorstCaseMicrousd({
          canonicalModelId: model.canonicalModelId,
          inputTokens,
          maxOutputTokens: parsedBody.max_tokens!,
          now: now(),
          pricingReviews: reviews,
        });
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.warn("[proxy] Funded AI pricing unavailable", { errorName });
      return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
    }
    const maxCostMicrousd = estimate.amountMicrousd;

    // Qualified Gmail uses a separately approved prepaid usage hold.
    const billing = qualified ? "prepaid" : checked.customerBilling;
    let authorization: Awaited<ReturnType<FundedPlatformClient["authorize"]>>;
    try {
      const claimKey = fundedClaimKey(c);
      authorization = qualified ? await qualified.authorize({ requestId, maxCostMicrousd, ...(claimKey ? { claimKey } : {}) }, state.lifetimeSignal) : await platform.authorize({
        credential,
        requestId,
        modelId: model.canonicalModelId,
        maxCostMicrousd,
        billingMode: "usage",
        ...(billing === "prepaid" ? {} : { billingPolicy: "postpaid" as const }), // Free runtimes prepay.
        ...(supportsUpstreamSelection ? { upstream: isBedrock
          ? "aws_bedrock" as const
          : isOpenAi ? "cloudflare_workers_ai" as const : "cloudflare_anthropic" as const } : {}),
        ...(isBedrock && bedrockSelection ? { upstreamSelection: bedrockSelection } : {}),
        ...(claimKey ? { claimKey } : {}),
      }, state.lifetimeSignal);
    } catch (error) {
      if (checked.discardCachedIdentity && error instanceof FundedControlPlaneError && error.identityDenied) {
        // Stale credentials and policy cannot consume the runtime's attempt quota.
        checked.discardCachedIdentity();
        runtimeAttempt.refund();
      } else {
        refundFundedCapacityAttempt(runtimeAttempt, error);
      }
      return controlPlaneError(c, error);
    }
    const reservation = authorization.reservation;
    if (!identitiesMatch(identity, authorization.identity)
      || !customerAuthorizationMatches(billing, reservation, { requestId, modelId: model.canonicalModelId, maxCostMicrousd })
      || (isBedrock ? reservation.upstream !== "aws_bedrock"
        || reservation.bedrockRouteFingerprint !== bedrock.fingerprint : reservation.upstream !== undefined
        && reservation.upstream !== (isOpenAi ? "cloudflare_workers_ai" : "cloudflare_anthropic"))) {
      await releaseBeforeStart(reservation.reservationId, authorization.identity.tokenId);
      return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
    }
    // Authorization can cross the operator review deadline. Release its
    // untouched reservation before start rather than dispatching stale pricing.
    const startReviews = !isBedrock && pricingRegistry
      ? await pricingReviewsFor(model.canonicalModelId, state.lifetimeSignal) : reviews;
    if (isBedrock ? !isBedrockPricingCurrent(bedrock.route, now())
      : startReviews === null || !isFundedModelPriceCurrent(model.canonicalModelId, now(), startReviews)) {
      await releaseBeforeStart(reservation.reservationId, authorization.identity.tokenId);
      return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
    }
    const acquiredLease = admission.acquireResources(runtimeRef);
    if (!acquiredLease) {
      if (!await releaseBeforeStart(reservation.reservationId, authorization.identity.tokenId)) {
        return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
      }
      runtimeAttempt.refund();
      return capacityLimited(c);
    }
    let resourceReleased = false;
    const resourceLease: AdmissionLease = {
      release: () => {
        if (resourceReleased) return;
        resourceReleased = true;
        acquiredLease.release();
        state.globalLease.release();
        activeRequests.delete(state.controller);
      },
    };
    state.resourceLease = resourceLease;
    const finalizationLocator = {
      reservationId: reservation.reservationId,
      tokenId: authorization.identity.tokenId,
    };
    const terminal = createRelayTerminalRecorder({ identity: authorization.identity, reservationId: reservation.reservationId,
      requestId, now, queue: settlementQueue, acknowledgementTimeoutMs: Math.min(10_000, 2 * config.platformTimeoutMs), shutdownSignal: shutdown.signal });
    const enqueueFinalization = async (
      result: FundedFinalization & { upstreamProvenance?: FundedUpstreamProvenance },
      terminalState: "completed" | "failed" | "cancelled" = "completed",
    ): Promise<void> => {
      if (result.mode === "conservative") {
        if (!await terminal.unknown(terminalState) && closing) terminalComplete = false;
      } else {
        settlementQueue.enqueue(customerExactFinalization(billing, finalizationLocator, result, terminalState));
      }
    };

    const firstResponseController = new AbortController();
    const firstResponseTimer = setTimeout(() => {
      firstResponseController.abort(new DOMException("AI first response timed out", "TimeoutError"));
    }, config.firstResponseTimeoutMs);
    const generationSignal = AbortSignal.any([state.lifetimeSignal, firstResponseController.signal]);
    const generationUrl = previewUpstream?.target ?? (isOpenAi && !isBedrock
      ? workersAiTarget(config.gatewayBaseUrl, model.nativeModelId).url
      : `${config.gatewayBaseUrl}${MESSAGES_PATH}${requestSearch}`);
    // Retain pseudonymous generation receipts even when gateway collection is
    // disabled. Payload suppression/ZDR remain set; counting and probes keep
    // their existing headers.
    const generationHeaders = new Headers(upstreamHeaders);
    if (!previewUpstream) generationHeaders.set("cf-aig-collect-log", "true");
    const generationInit: RequestInit = {
      method: "POST",
      headers: generationHeaders,
      body: requestBody,
      redirect: "error",
      signal: generationSignal,
    };
    const cloudflareProvenance: FundedUpstreamProvenance | undefined = !isBedrock && supportsUpstreamSelection
      ? { upstream: isOpenAi ? "cloudflare_workers_ai" : "cloudflare_anthropic",
        routeId: isOpenAi ? "cloudflare-workers-ai" : "cloudflare-anthropic",
        resolvedModel: model.nativeModelId, pricingVersion: estimate.pricingVersion }
      : undefined;
    let dispatched = false;
    let startedConfirmed = false;
    try {
      await qualified?.validate(generationSignal, generationUrl);
      const started = await platform.start(
        { reservationId: reservation.reservationId, tokenId: authorization.identity.tokenId,
          ...(reservation.billingMode === "usage" ? { executionId: terminal.executionId } : {}) },
        state.lifetimeSignal,
      );
      if (started.reservationId !== reservation.reservationId
        || started.requestId !== requestId || started.tokenId !== authorization.identity.tokenId
        || reservation.billingMode === "usage" && started.executionId !== terminal.executionId) {
        throw new Error("Funded AI start response did not match its reservation");
      }
      terminal.started(started);
      startedConfirmed = true;
      if (!isBedrock && pricingRegistry) {
        const current = await pricingRegistry.read(model.canonicalModelId, generationSignal, true);
        if (!current || current.version !== estimate.pricingVersion
          || Date.parse(current.validThrough) <= now().getTime() || generationSignal.aborted) {
          clearTimeout(firstResponseTimer);
          // Platform started this reservation. Relay can attest zero provider cost
          // because the generation request has not been dispatched.
          await enqueueFinalization({ mode: "exact", actualCostMicrousd: 0,
            ...(cloudflareProvenance ? { upstreamProvenance: cloudflareProvenance } : {}) }, "failed");
          resourceLease.release();
          state.resourceLease = null;
          return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
        }
      }
      await qualified?.validate(generationSignal, generationUrl);
      if (bedrock && !isBedrockPricingCurrent(bedrock.route, now())) {
        clearTimeout(firstResponseTimer);
        await enqueueFinalization({ mode: "exact", actualCostMicrousd: 0,
          upstreamProvenance: bedrockRouteProvenance(bedrock.route) }, "failed");
        resourceLease.release();
        state.resourceLease = null;
        return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
      }
      dispatched = true;
      let upstreamProvenance: FundedUpstreamProvenance | undefined;
      let upstream: Response;
      if (isBedrock) {
        const dispatchedResult = await bedrock.upstream.dispatch({
          request: parsedBody as ReturnType<typeof serializeFundedOpenAiRequest>["request"],
          requestId,
          signal: generationSignal,
        });
        upstream = terminal.response(dispatchedResult.response);
        if (dispatchedResult.provenance.upstream !== "aws_bedrock"
          || dispatchedResult.provenance.bedrockRouteFingerprint !== bedrock.fingerprint) {
          void upstream.body?.cancel("Bedrock dispatch did not match the reservation")
            .catch((error: unknown) => console.warn("[proxy] Bedrock response cancellation failed", error instanceof Error ? error.name : typeof error));
          throw new BedrockUpstreamError("invalid_response");
        }
        upstreamProvenance = dispatchedResult.provenance;
      } else {
        const fetched = terminal.response(await fetchImpl(generationUrl, generationInit));
        try { await qualified?.validate(state.lifetimeSignal, generationUrl); }
        catch (error) { await fetched.body?.cancel().catch(cleanup => console.warn("[qualified-relay] Result cleanup:", cleanup instanceof Error ? cleanup.name : "UnknownError")); throw error; }
        upstreamProvenance = cloudflareProvenance;
        upstream = isOpenAi && fetched.ok
          ? normalizeWorkersAiResponse(fetched, model.nativeModelId, config.maxResponseBytes) : fetched;
      }
      clearTimeout(firstResponseTimer);
      if (!upstream.ok) {
        if (!isBedrock) pricingRegistry?.reportFailure(model.canonicalModelId, estimate.pricingVersion, upstream.status, generationSignal);
        const rejection = await classifyFundedUpstreamRejection({
          upstream, canonicalModelId: model.canonicalModelId,
          requestPath: c.req.path, signal: state.lifetimeSignal,
        });
        await enqueueFinalization(rejection.mode === "exact" && upstreamProvenance
          ? { ...rejection, upstreamProvenance }
          : rejection, "failed");
        if (upstream.status === 429) {
          console.warn("[proxy] Funded AI upstream rate limited", {
            retryAfterSeconds: rateLimitHeader(upstream, "retry-after"),
            inputTokensRemaining: rateLimitHeader(upstream, "anthropic-ratelimit-input-tokens-remaining"),
          });
        }
        resourceLease.release();
        state.resourceLease = null;
        if (upstream.status === 429) {
          return errorResponse(c, 429, "rate_limit_error", "AI capacity is temporarily limited");
        }
        console.warn("[proxy] Funded AI upstream rejected request", { status: upstream.status });
        return errorResponse(c, 502, "api_error", "AI access is temporarily unavailable");
      }
      if (!upstream.body) {
        await enqueueFinalization({ mode: "conservative" });
        resourceLease.release();
        state.resourceLease = null;
        return new Response(null, { status: upstream.status, headers: safeUpstreamHeaders(upstream) });
      }
      let completedSourceBytes: number | undefined;
      const responseSource = qualified ? coalesceQualifiedResponse(upstream.body, {
        onComplete: bytes => { completedSourceBytes = bytes; },
      }) : upstream.body;
      const responseBody = boundedBody(
        responseSource,
        config.maxResponseBytes,
        resourceLease,
        (reason) => state.controller.abort(reason),
        state.lifetimeSignal,
        (() => {
          const tracker = createFundedUsageTracker({
            contentType: upstream.headers.get("content-type") ?? "application/json",
            nativeModelId: model.nativeModelId,
            canonicalModelId: model.canonicalModelId,
            pricingVersion: estimate.pricingVersion,
            maxCaptureBytes: config.maxResponseBytes,
            ...(isBedrock ? {
              priceUsage: (usage) => priceBedrockUsageMicrousd({
                route: bedrock.route, pricingVersion: estimate.pricingVersion, usage,
              }),
            } : {}),
          });
          let trackedBytes = 0;
          const complete = () => {
            const finalization = tracker.complete();
            return enqueueFinalization(finalization.mode === "exact" && upstreamProvenance
              ? { ...finalization, upstreamProvenance }
              : finalization);
          };
          return {
            push: (chunk: Uint8Array) => { tracker.push(chunk); trackedBytes += chunk.byteLength; },
            complete,
            // Only source EOF and every observed byte permit exact usage.
            // Refusing output must not erase already-known provider usage.
            ambiguous: () => qualified && completedSourceBytes !== undefined && trackedBytes === completedSourceBytes
              ? complete()
              : enqueueFinalization({ mode: "conservative" }, "cancelled"),
            unconfirmed: () => { if (closing) terminalComplete = false; },
          };
        })(),
        Math.min(10_000, 2 * config.platformTimeoutMs),
        qualified ? () => qualified.validate(state.lifetimeSignal, generationUrl) : undefined,
      );
      state.handedOff = true;
      return new Response(responseBody, { status: upstream.status, headers: safeUpstreamHeaders(upstream) });
    } catch (error) {
      clearTimeout(firstResponseTimer);
      if (qualified && !dispatched && startedConfirmed) {
        enqueueFinalization({ mode: 'exact', actualCostMicrousd: 0 }); resourceLease.release(); state.resourceLease = null;
        return controlPlaneError(c, error);
      }
      if (!dispatched && (qualified || error instanceof FundedControlPlaneError)) {
        const released = await releaseBeforeStart(reservation.reservationId, authorization.identity.tokenId);
        resourceLease.release();
        state.resourceLease = null;
        if (!released) return errorResponse(c, 503, "api_error", "AI access is temporarily unavailable");
        refundFundedCapacityAttempt(runtimeAttempt, error);
        return controlPlaneError(c, error);
      }
      const confirmedBedrockThrottle = isBedrock && error instanceof BedrockUpstreamError
        && error.kind === "throttled";
      await enqueueFinalization(confirmedBedrockThrottle
        ? {
            mode: "exact",
            actualCostMicrousd: 0,
            upstreamProvenance: bedrockRouteProvenance(bedrock.route),
          }
        : { mode: "conservative" }, "failed");
      resourceLease.release();
      state.resourceLease = null;
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.warn("[proxy] Funded AI upstream request failed", { errorName });
      if (qualified && error instanceof FundedControlPlaneError) return controlPlaneError(c, error);
      if (error instanceof BedrockUpstreamError && error.kind === "throttled") return rateLimited(c);
      if (state.lifetimeSignal.aborted || firstResponseController.signal.aborted) {
        return errorResponse(c, 504, "timeout_error", "AI access timed out");
      }
      return errorResponse(c, 502, "api_error", "AI access is temporarily unavailable");
    }
  }

  async function handleEvaluation(c: Context, state: ActiveRequestState, probe = false): Promise<Response> {
    if (config.cloudflarePreview) {
      return jevNotStarted(errorResponse(c, 403, "permission_error", "This model is not enabled"));
    }
    if (!config.workersAiToken) {
      return jevNotStarted(errorResponse(c, 503, "api_error", "AI access is temporarily unavailable"));
    }
    let pricing: ReturnType<typeof reviewedJevPricing>;
    try {
      pricing = reviewedJevPricing(now(), config.jevPricingReview);
    } catch (error) {
      console.warn("[proxy] Jev pricing unavailable", { errorName: error instanceof Error ? error.name : "UnknownError" });
      return jevNotStarted(errorResponse(c, 503, "api_error", "AI access is temporarily unavailable"));
    }
    let requestBody: string;
    try {
      const body: unknown = probe ? fixedJevProbeRequest() : JSON.parse(await c.req.text());
      requestBody = serializeFundedJevEvaluationRequest(body).body;
    } catch (error) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      console.warn("[proxy] Funded Jev request rejected", requestRejectionDiagnostic(error));
      return jevNotStarted(errorResponse(c, 400, "invalid_request_error", "Invalid AI request"));
    }

    const credential = fundedCredential(c);
    const checkInput = FundedAiPolicyCheckRequestSchema.safeParse({
      credential,
      modelId: JEV_MODEL_ID,
    });
    if (!checkInput.success) return jevNotStarted(errorResponse(c, 401, "authentication_error", "Unauthorized"));
    let checked: Awaited<ReturnType<FundedPlatformClient["check"]>>;
    try {
      checked = await platform.check(checkInput.data, state.lifetimeSignal);
      reviewedJevPricing(now(), pricing);
    } catch (error) {
      return jevNotStarted(controlPlaneError(c, error));
    }
    const runtimeRef = runtimeAdmissionRef(checked.identity, config.metadataSecret);
    if (!admission.admitRuntime(runtimeRef)) {
      return jevNotStarted(errorResponse(c, 429, "rate_limit_error", "AI capacity is temporarily limited"));
    }
    const requestId = requestIdFactory();
    let authorization: Awaited<ReturnType<FundedPlatformClient["authorize"]>>;
    try {
      authorization = await platform.authorize({
        credential,
        requestId,
        modelId: JEV_MODEL_ID,
        maxCostMicrousd: config.jevMaxCostMicrousd,
        billingMode: "usage",
        billingPolicy: "postpaid",
        jevPricingVersion: pricing.version,
      }, state.lifetimeSignal);
    } catch (error) {
      return jevNotStarted(controlPlaneError(c, error));
    }
    const reservation = authorization.reservation;
    if (!identitiesMatch(checked.identity, authorization.identity)
      || !postpaidAuthorizationMatches(reservation, { requestId, modelId: JEV_MODEL_ID, maxCostMicrousd: config.jevMaxCostMicrousd })
      || reservation.jevPricingVersion !== pricing.version) {
      await releaseBeforeStart(reservation.reservationId, authorization.identity.tokenId);
      return jevNotStarted(errorResponse(c, 503, "api_error", "AI access is temporarily unavailable"));
    }

    const acquiredLease = admission.acquireResources(runtimeRef);
    if (!acquiredLease) {
      await releaseBeforeStart(reservation.reservationId, authorization.identity.tokenId);
      return jevNotStarted(errorResponse(c, 429, "rate_limit_error", "AI capacity is temporarily limited"));
    }
    let resourceReleased = false;
    const resourceLease: AdmissionLease = {
      release: () => {
        if (resourceReleased) return;
        resourceReleased = true;
        acquiredLease.release();
        state.globalLease.release();
        activeRequests.delete(state.controller);
      },
    };
    state.resourceLease = resourceLease;
    const finalizationLocator = {
      reservationId: reservation.reservationId,
      tokenId: authorization.identity.tokenId,
    };
    const terminal = createRelayTerminalRecorder({ identity: authorization.identity, reservationId: reservation.reservationId,
      requestId, now, queue: settlementQueue, acknowledgementTimeoutMs: Math.min(10_000, 2 * config.platformTimeoutMs), shutdownSignal: shutdown.signal });
    const enqueueFinalization = async (result: FundedFinalization | {
      mode: "exact";
      actualCostMicrousd: number;
      jevProvenance: { resolvedModel: string; pricingVersion: string };
    }): Promise<void> => {
      if (result.mode === "exact" && result.actualCostMicrousd <= config.jevMaxCostMicrousd) {
        settlementQueue.enqueue({ ...finalizationLocator, ...result });
      } else {
        if (!await terminal.unknown("failed") && closing) terminalComplete = false;
      }
    };

    const deadline = AbortSignal.timeout(config.firstResponseTimeoutMs);
    const evaluationSignal = AbortSignal.any([state.lifetimeSignal, deadline]);
    let started = false;
    let dispatched = false;
    let exactCompletion: Extract<FundedAiFinalizationRequest, { mode: "exact" }> | undefined;
    let chargeSubmitted = false;
    const startedAt = now().getTime();
    try {
      // Keep the admitted review; a new deployment attestation cannot renew this request.
      reviewedJevPricing(now(), pricing);
      const startResult = await platform.start(
        { reservationId: reservation.reservationId, tokenId: authorization.identity.tokenId, executionId: terminal.executionId },
        state.lifetimeSignal,
      );
      if (startResult.reservationId !== reservation.reservationId
        || startResult.requestId !== requestId || startResult.tokenId !== authorization.identity.tokenId
        || startResult.executionId !== terminal.executionId) {
        throw new Error("Funded AI start response did not match its reservation");
      }
      terminal.started(startResult);
      started = true;
      // A successful platform start is not evidence of an upstream call.
      reviewedJevPricing(now(), pricing);
      evaluationSignal.throwIfAborted();
      const target = cloudflareJevTarget(config.gatewayBaseUrl);
      dispatched = true;
      const upstream = await fetchImpl(target.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.workersAiToken}`,
          "cf-aig-gateway-id": target.gatewayId,
          "cf-aig-skip-cache": "true",
          "cf-aig-collect-log-payload": "false",
          "content-type": "application/json",
        },
        body: requestBody,
        redirect: "error",
        signal: evaluationSignal,
      });
      const text = await readBoundedText(terminal.response(upstream), config.maxControlResponseBytes);
      if (!upstream.ok) {
        await enqueueFinalization({ mode: "conservative" });
        resourceLease.release();
        state.resourceLease = null;
        if (upstream.status === 429) {
          return errorResponse(c, 429, "rate_limit_error", "AI capacity is temporarily limited");
        }
        console.warn("[proxy] Funded Jev upstream rejected request", { status: upstream.status });
        return errorResponse(c, 502, "api_error", "AI access is temporarily unavailable");
      }
      let value: unknown;
      try {
        value = JSON.parse(text) as unknown;
      } catch (error) {
        if (error instanceof SyntaxError) throw new Error("Jev response was invalid");
        throw error;
      }
      const normalized = normalizeFundedJevEvaluationResponse({
        value,
        requestId,
        latencyMs: Math.max(0, now().getTime() - startedAt),
        pricing,
      });
      if (normalized.actualCostMicrousd === null
        || normalized.actualCostMicrousd > config.jevMaxCostMicrousd) {
        throw new Error("Jev response cost was unavailable or exceeded its bound");
      }
      const finalization = {
        mode: "exact",
        actualCostMicrousd: normalized.actualCostMicrousd,
        jevProvenance: {
          resolvedModel: normalized.resolvedModel,
          pricingVersion: normalized.pricingVersion,
        },
      } as const;
      exactCompletion = { ...finalizationLocator, ...finalization };
      if (probe) {
        // Complete every abortable readiness prerequisite before customer debit.
        evaluationSignal.throwIfAborted();
        const latest = await platform.check(checkInput.data, state.lifetimeSignal);
        if (!identitiesMatch(checked.identity, latest.identity)
          || checked.policy.globalRevision !== latest.policy.globalRevision
          || checked.policy.runtimeRevision !== latest.policy.runtimeRevision) throw new Error("Jev probe authorization changed");
        reviewedJevPricing(now(), pricing); evaluationSignal.throwIfAborted();
        chargeSubmitted = true;
        const settled = await platform.finalize(exactCompletion, state.lifetimeSignal);
        assertJevProbeSettlement(settled, { ...finalizationLocator, requestId, actualCostMicrousd: normalized.actualCostMicrousd });
      } else await enqueueFinalization(finalization);
      resourceLease.release();
      state.resourceLease = null;
      return probe ? c.json({ ready: true, priceValidThrough: pricing.validThrough }, 200) : c.json(normalized.result, 200);
    } catch (error) {
      if (!started) {
        await releaseBeforeStart(reservation.reservationId, authorization.identity.tokenId);
      } else if (!dispatched) {
        const task = { ...finalizationLocator, mode: "not_dispatched" as const,
          expectedRequestId: requestId, jevPricingVersion: pricing.version };
        try {
          const settled = await platform.finalize(task, controlSignal());
          assertJevProbeSettlement(settled, { ...finalizationLocator, requestId, actualCostMicrousd: 0 });
        } catch (settlementError) {
          console.warn("[proxy] Jev no-dispatch settlement will retry", {
            errorName: settlementError instanceof Error ? settlementError.name : "UnknownError",
          });
          settlementQueue.enqueue(task);
        }
      } else if (exactCompletion) {
        // Once submitted, a lost acknowledgement/abort may follow a committed
        // debit. Retry identical accounting; never retroactively change policy.
        settlementQueue.enqueue(chargeSubmitted ? exactCompletion : { ...exactCompletion, customerCharge: "waived" });
      } else {
        await enqueueFinalization({ mode: "conservative" });
      }
      resourceLease.release();
      state.resourceLease = null;
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.warn("[proxy] Funded Jev upstream request failed", { errorName });
      if (state.lifetimeSignal.aborted || deadline.aborted) {
        return dispatched ? errorResponse(c, 504, "timeout_error", "AI access timed out")
          : jevNotStarted(errorResponse(c, 504, "timeout_error", "AI access timed out"));
      }
      return dispatched ? errorResponse(c, 502, "api_error", "AI access is temporarily unavailable")
        : jevNotStarted(errorResponse(c, 502, "api_error", "AI access is temporarily unavailable"));
    }
  }

  return {
    pricingReviewsFor,
    register(app) {
      app.use("/v1/*", async (c, next) => {
        if (c.req.path === JEV_READINESS_PATH
          && !jevProbeControlAuthorized(c.req.header("authorization"), config.relayControlToken)) {
          return errorResponse(c, 403, "permission_error", "AI access is unavailable");
        }
        const providedKey = fundedCredential(c);
        if (isQualifiedFundedCredential(providedKey) && c.req.path !== CHAT_COMPLETIONS_PATH)
          return errorResponse(c, 503, 'api_error', 'AI access is temporarily unavailable');
        if (!(isFundedProxyApiKey(providedKey) || isQualifiedFundedCredential(providedKey))) return next();
        if (c.req.method !== "POST") return errorResponse(c, 404, "not_found_error", "AI route not found");
        if (c.req.path !== MESSAGES_PATH && c.req.path !== COUNT_TOKENS_PATH
          && c.req.path !== CHAT_COMPLETIONS_PATH && c.req.path !== EVALUATE_PATH && c.req.path !== JEV_READINESS_PATH) {
          return errorResponse(c, 404, "not_found_error", "AI route not found");
        }
        const search = new URL(c.req.url).search;
        const isAnthropicMessagesPath = c.req.path === MESSAGES_PATH || c.req.path === COUNT_TOKENS_PATH;
        if (search !== "" && !(isAnthropicMessagesPath && search === CLAUDE_CODE_BETA_QUERY)) {
          return errorResponse(c, 404, "not_found_error", "AI route not found");
        }
        if (!c.req.header("content-type")?.toLowerCase().startsWith("application/json")) {
          return errorResponse(c, 415, "invalid_request_error", "Content-Type must be application/json");
        }
        const globalLease = admission.acquireGlobal();
        if (!globalLease) {
          if (c.req.path === EVALUATE_PATH) {
            return jevNotStarted(errorResponse(c, 429, "rate_limit_error", "AI capacity is temporarily limited"));
          }
          return admission.globalRefusalReason() === "busy" ? capacityLimited(c) : rateLimited(c);
        }
        const controller = new AbortController();
        activeRequests.add(controller);
        const state: ActiveRequestState = {
          controller,
          globalLease,
          lifetimeSignal: AbortSignal.any([
            c.req.raw.signal,
            controller.signal,
            AbortSignal.timeout(config.timeoutMs),
          ]),
          resourceLease: null,
          handedOff: false,
        };
        requestStates.set(c, state);
        try {
          await next();
        } finally {
          requestStates.delete(c);
          if (!state.handedOff) {
            state.resourceLease?.release();
            state.globalLease.release();
            activeRequests.delete(controller);
          }
        }
      });

      const limit = (maxSize: number) => bodyLimit({
        maxSize,
        onError: (c: Context) => errorResponse(c, 413, "invalid_request_error", "AI request is too large"),
      });
      const messagesLimit = limit(config.maxBodyBytes);
      const countLimit = limit(Math.min(config.maxBodyBytes, COUNT_TOKENS_BODY_LIMIT_BYTES));
      app.use(MESSAGES_PATH, async (c, next) => requestStates.has(c) ? messagesLimit(c, next) : next());
      app.use(CHAT_COMPLETIONS_PATH, async (c, next) => requestStates.has(c) ? messagesLimit(c, next) : next());
      app.use(EVALUATE_PATH, async (c, next) => requestStates.has(c) ? messagesLimit(c, next) : next());
      app.use(JEV_READINESS_PATH, limit(1024));
      app.use(JEV_READINESS_PATH, async (c, next) => {
        if (!requestStates.has(c)) return next();
        try {
          const body: unknown = JSON.parse(await c.req.text());
          if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0) {
            return errorResponse(c, 400, "invalid_request_error", "Invalid AI request");
          }
        } catch (error) {
          console.warn("[proxy] Invalid Jev probe body", { errorName: error instanceof Error ? error.name : "UnknownError" });
          return errorResponse(c, 400, "invalid_request_error", "Invalid AI request");
        }
        return next();
      });
      app.use(COUNT_TOKENS_PATH, async (c, next) => requestStates.has(c) ? countLimit(c, next) : next());
      app.all("/v1/*", async (c, next) => {
        const state = requestStates.get(c);
        if (!state) return next();
        return c.req.path === EVALUATE_PATH || c.req.path === JEV_READINESS_PATH
          ? handleEvaluation(c, state, c.req.path === JEV_READINESS_PATH) : handle(c, state);
      });
    },
    close(shutdownSignal?: AbortSignal) {
      if (closeResult) return closeResult;
      const signal = shutdownSignal ?? AbortSignal.timeout(RELAY_SHUTDOWN_TIMEOUT_MS);
      closing = true;
      pricingShutdown.abort("relay shutting down");
      admission.close();
      settlementQueue.beginShutdown(signal);
      // Install the deadline before cancellation starts, without aborting the
      // live terminal retry until that shared deadline actually expires.
      const abort = () => shutdown.abort(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
      closeResult = (async () => {
        try {
          const ended = await activeRequests.close(Math.min(10_000, 2 * config.platformTimeoutMs), signal);
          const acknowledged = await settlementQueue.close(signal);
          return ended && acknowledged && terminalComplete && !signal.aborted;
        } finally {
          bedrockRegistry.close();
          signal.removeEventListener("abort", abort);
        }
      })();
      return closeResult;
    },
  };
}

export type { FundedRelayConfig } from "./funded-relay-config.js";
export { resolveFundedRelayConfig } from "./funded-relay-config.js";
