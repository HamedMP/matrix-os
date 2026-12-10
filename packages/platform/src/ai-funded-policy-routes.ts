import {
  FundedAiAuthorizationRequestSchema,
  FundedAiTerminalOutcomeRequestSchema, FundedAiExecutionRecoveryBatchRequestSchema,
  FundedAiExecutionRecoveryRequestSchema,
  FundedAiOperatorGlobalPolicyResponseSchema,
  FundedAiOperatorGlobalPolicyUpdateRequestSchema,
  FundedAiOperatorRuntimePolicyResponseSchema,
  FundedAiOperatorRuntimePolicyUpdateRequestSchema,
  FundedAiPromotionalGrantResponseSchema,
  FundedAiFinalizationRequestSchema,
  FundedAiPolicyCheckRequestSchema,
  FundedAiPricingReviewSnapshotSchema, FundedAiPricingRouteFailureSchema, type FundedAiPricingReview,
  FundedAiPolicyCheckResponseSchema,
  FUNDED_AI_PINNED_BEDROCK_VERSION,
  FundedAiSafeErrorSchema,
  FUNDED_AI_DAILY_LIMIT_MESSAGE,
  FundedAiReleaseRequestSchema,
  FundedAiRuntimeFundingSummaryResponseSchema,
  FundedAiRuntimeChatFundingSummaryResponseSchema,
  FundedAiRuntimeFundingSummaryRequestSchema,
  FundedAiUpstreamPreferenceResponseSchema,
  FundedAiUpstreamPreferenceUpdateRequestSchema,
  FundedAiRouteReadinessReceiptSchema,
  FundedAiRouteReadinessRequestSchema,
  FUNDED_AI_LEGACY_READINESS_MODEL_IDS,
  FUNDED_AI_READINESS_CATALOG,
  FUNDED_AI_READINESS_TIMEOUTS,
  FUNDED_CLOUDFLARE_PREVIEW_COHORT_MODEL_IDS,
  isFundedCloudflarePreviewCohortModel,
  isFundedCloudflarePreviewModel,
  isFundedThirdPartyPreviewModel,
  matchesFundedCloudflarePreviewBinding,
  type FundedAiIdentity,
  JEV_MODEL_ID,
  FundedAiSettlementRequestSchema,
  FundedAiStartRequestSchema,
  IsoTimestampSchema,
  FundedAiRuntimeCredentialIssueRequestSchema,
  type FundedAiSafeError,
  IsolatedChatEnvelopeSchema, type IsolatedChatEnvelope,
} from "@matrix-os/contracts";
import { createHash, randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { RuntimeSlotSchema } from "./customer-vps-schema.js";
import { getRunningUserMachineByHandle, type PlatformDB } from "./db.js";
import { AiFundedPolicyError, type AiFundedPolicyRepository } from "./ai-funded-policy-repository.js";
import { buildPlatformRuntimeVerificationToken, timingSafeTokenEquals } from "./platform-token.js";
import { FUNDED_PROBE_MODELS, type FundedModelProbeService } from "./ai-funded-model-probes.js";
import type { AiFundedUpstreamPreferenceRepository } from "./ai-funded-upstream-preference.js";
import { observeFundedModelRoutes } from "./ai-funded-route-observations.js";
import { CreditUsageIntervalSchema, usageDay } from "@matrix-os/contracts/ai-usage";
import { readCreditUsage, readDailyCreditSpend } from "./ai-funded-daily-credit-spend.js";
import { fundedReadinessPhase } from "./ai-funded-readiness-phase.js";
import { isBoundedPreviewProvisioningClass, readActivePreviewRuntimeAccess } from "./preview-runtime-access.js";
import { createQualifiedFundedRuntimeRoutes, createQualifiedFundedRelayRoutes } from './ai-funded-qualified-routes.js';
import type { QualifiedFundedService } from './ai-funded-qualified-service.js';

const RUNTIME_BODY_LIMIT = 1024;
const RELAY_BODY_LIMIT = 4 * 1024;
const HandleSchema = z.string().min(1).max(63).regex(/^[a-z0-9][a-z0-9-]*$/);
const EmptyBodySchema = z.object({}).strict();
const RuntimeQuerySchema = z.object({ runtimeSlot: RuntimeSlotSchema }).strict();
const EmptyQuerySchema = z.object({}).strict();
const CleanupBodySchema = z.object({ limit: z.number().int().min(1).max(1_000) }).strict();
const PromotionCampaignSchema = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/);
const PromotionAmountSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const MAX_PENDING_ROUTE_FUNDING_READS = 8;
const pendingRouteFundingReads = new Set<Promise<unknown>>();

async function beforeDeadline<T>(work: Promise<T>, deadlineAtMs: number): Promise<T> {
  const remaining = deadlineAtMs - Date.now();
  if (remaining <= 0) throw new Error("Funded route readiness timed out");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Funded route readiness timed out")), remaining);
    })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export type AiFundedPromotionalGrantConfig = { enabled: false } | {
  enabled: true;
  campaignId: string;
  amountMicrousd: number;
  expiresAt: string;
};

export type AiFundedControlPlaneConfig = { enabled: false } | {
  enabled: true;
  platformSecret: string;
  relayControlToken: string;
  credentialHashSecret: string;
  credentialTtlMs: number;
  issueCooldownMs: number;
  policyFreshnessMs: number;
  promotionalGrant: AiFundedPromotionalGrantConfig;
};

function boundedInteger(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error("Funded AI control plane is misconfigured");
  }
  return value;
}

function loadPromotionalGrantConfig(env: NodeJS.ProcessEnv): AiFundedPromotionalGrantConfig {
  if (env.AI_FUNDED_PROMOTIONAL_GRANT_ENABLED !== "true") return { enabled: false };
  const campaignId = PromotionCampaignSchema.safeParse(env.AI_FUNDED_PROMOTIONAL_GRANT_CAMPAIGN_ID);
  const amountMicrousd = PromotionAmountSchema.safeParse(Number(env.AI_FUNDED_PROMOTIONAL_GRANT_MICROUSD ?? "5000000"));
  const expiresAt = IsoTimestampSchema.safeParse(env.AI_FUNDED_PROMOTIONAL_GRANT_EXPIRES_AT);
  if (!campaignId.success || !amountMicrousd.success || !expiresAt.success) {
    throw new Error("Funded AI promotional grant is misconfigured");
  }
  return {
    enabled: true,
    campaignId: campaignId.data,
    amountMicrousd: amountMicrousd.data,
    expiresAt: expiresAt.data,
  };
}

export function loadAiFundedControlPlaneConfig(env: NodeJS.ProcessEnv): AiFundedControlPlaneConfig {
  if (env.MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED !== "true") return { enabled: false };
  const platformSecret = env.PLATFORM_SECRET ?? "";
  // Match relay-side readSecret(): bearer transport cannot preserve surrounding
  // whitespace from secret-manager inputs. Identity/hash secrets stay byte-exact.
  const relayControlToken = (env.AI_RELAY_CONTROL_TOKEN ?? "").trim();
  const credentialHashSecret = env.AI_FUNDED_CREDENTIAL_HASH_SECRET ?? "";
  const secrets = [platformSecret, relayControlToken, credentialHashSecret];
  if (secrets.some((secret) => secret.length < 32) || new Set(secrets).size !== secrets.length) {
    throw new Error("Funded AI control plane credentials are misconfigured");
  }
  return {
    enabled: true,
    platformSecret,
    relayControlToken,
    credentialHashSecret,
    credentialTtlMs: boundedInteger(env.AI_FUNDED_CREDENTIAL_TTL_MS, 15 * 60_000, 60_000, 60 * 60_000),
    issueCooldownMs: boundedInteger(env.AI_FUNDED_ISSUE_COOLDOWN_MS, 30_000, 1_000, 60 * 60_000),
    policyFreshnessMs: boundedInteger(env.AI_FUNDED_POLICY_FRESHNESS_MS, 60_000, 1_000, 5 * 60_000),
    promotionalGrant: loadPromotionalGrantConfig(env),
  };
}

function noStore(c: Context): void {
  c.header("Cache-Control", "no-store, private");
  c.header("CDN-Cache-Control", "no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
}

function runtimeVerificationToken(options: {
  platformSecret: string;
  previewRuntimeSecret?: string;
}, machine: NonNullable<Awaited<ReturnType<typeof getRunningUserMachineByHandle>>>): string {
  const secret = isBoundedPreviewProvisioningClass(machine.provisioningClass)
    ? options.previewRuntimeSecret
    : options.platformSecret;
  if (!secret) throw new Error("Runtime authentication is unavailable");
  return buildPlatformRuntimeVerificationToken({
    handle: machine.handle,
    machineId: machine.machineId,
    runtimeSlot: machine.runtimeSlot,
  }, secret, machine.runtimeTokenEpoch);
}

async function authenticatedRuntimeMachine(
  c: Context,
  options: { db: PlatformDB; platformSecret: string; previewRuntimeSecret?: string;
    cloudflareBinding?: FundedAiIdentity; now?: () => Date },
  runtimeSlot: string,
): Promise<Awaited<ReturnType<typeof getRunningUserMachineByHandle>> | undefined> {
  const handle = HandleSchema.parse(c.req.param("handle"));
  const machine = await getRunningUserMachineByHandle(options.db, handle, runtimeSlot);
  if (!machine) return undefined;
  if (options.cloudflareBinding && (machine.provisioningClass !== "private-preview"
    || !matchesFundedCloudflarePreviewBinding(options.cloudflareBinding, {
      ownerId: machine.clerkUserId, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot,
    }))) return undefined;
  let runtimeSecret = options.platformSecret;
  if (isBoundedPreviewProvisioningClass(machine.provisioningClass)) {
    const allocation = await readActivePreviewRuntimeAccess(options.db, {
      ownerId: machine.clerkUserId, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot,
    }, (options.now ?? (() => new Date()))());
    if (!allocation || !options.previewRuntimeSecret) return undefined;
    runtimeSecret = options.previewRuntimeSecret;
  }
  const authorization = c.req.header("authorization");
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
  const expected = runtimeVerificationToken({ ...options, platformSecret: runtimeSecret }, machine);
  return timingSafeTokenEquals(token, expected) ? machine : undefined;
}

function safeError(code: Exclude<FundedAiSafeError["error"]["code"], "busy" | "daily_limit">): FundedAiSafeError {
  const message = {
    unauthorized: "Unauthorized",
    access_disabled: "Matrix-funded AI is unavailable",
    model_not_allowed: "This model is not available",
    rate_limited: "Try again later",
    revision_conflict: "Policy changed; refresh and try again",
    insufficient_credit: "Not enough Matrix AI credit",
    budget_exceeded: "Monthly AI budget reached",
    idempotency_conflict: "Request already used",
    reservation_expired: "AI usage reservation expired",
    over_settlement: "AI usage exceeds its reservation",
    reservation_closed: "AI usage reservation is already closed",
    invalid_request: "Invalid request",
    not_found: "Runtime not found",
    unavailable: "Service unavailable",
  }[code];
  return FundedAiSafeErrorSchema.parse({ error: { code, message } });
}

function policyErrorResponse(c: Context, error: unknown) {
  if (error instanceof AiFundedPolicyError) {
    if (error.code === "unauthorized") return c.json(safeError("unauthorized"), 401);
    if (error.code === "identity_mismatch") return c.json(safeError("not_found"), 404);
    if (error.code === "not_found") return c.json(safeError("not_found"), 404);
    if (error.code === "rate_limited") {
      return c.json(error.reason ? { error: { ...safeError("rate_limited").error, reason: error.reason } } : safeError("rate_limited"), 429);
    }
    if (error.code === "daily_limit") {
      if (!error.retry) return c.json(safeError("unavailable"), 503);
      c.header("Retry-After", String(error.retry.afterSeconds));
      return c.json(FundedAiSafeErrorSchema.parse({
        error: { code: "daily_limit", message: FUNDED_AI_DAILY_LIMIT_MESSAGE, resetAt: error.retry.at },
      }), 429);
    }
    if (error.code === "busy" && error.retry) {
      c.header("Retry-After", String(error.retry.afterSeconds));
      return c.json(FundedAiSafeErrorSchema.parse({
        error: { code: "busy", message: "Matrix AI is busy; try again later", retryAt: error.retry.at },
      }), 503);
    }
    if (error.code === "busy") return c.json(safeError("unavailable"), 503);
    if (error.code === "revision_conflict") return c.json(safeError("revision_conflict"), 409);
    if (error.code === "idempotency_conflict") return c.json(safeError("idempotency_conflict"), 409);
    if (error.code === "reservation_expired") return c.json(safeError("reservation_expired"), 409);
    if (error.code === "over_settlement") return c.json(safeError("over_settlement"), 409);
    if (error.code === "reservation_closed") return c.json(safeError("reservation_closed"), 409);
    if (error.code === "insufficient_credit") return c.json(safeError("insufficient_credit"), 402);
    if (error.code === "budget_exceeded") return c.json(safeError("budget_exceeded"), 403);
    if (error.code === "model_not_allowed") return c.json(safeError("model_not_allowed"), 403);
    if (error.code === "unavailable") return c.json(safeError("unavailable"), 503);
    return c.json(safeError("access_disabled"), 403);
  }
  const errorName = error instanceof Error ? error.name : typeof error;
  console.error(`[ai-funded-policy] request failed (${errorName})`);
  return c.json(safeError("unavailable"), 503);
}

async function readStrictJson(c: Context): Promise<unknown> {
  const text = await c.req.text();
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    const category = error instanceof SyntaxError ? "syntax_error" : "unexpected_error";
    // Log only a coarse category. The request body may contain provider
    // credentials and must never be included in platform logs.
    console.warn(`[ai-funded-policy] invalid JSON body (${category})`);
    return Symbol.for("invalid-json");
  }
}

export function createAiFundedRuntimeRoutes(options: {
  db: PlatformDB;
  platformSecret: string;
  previewRuntimeSecret?: string;
  repository: AiFundedPolicyRepository;
  topUpEnabled?: boolean;
  promotionalGrant?: AiFundedPromotionalGrantConfig;
  routeProbes?: FundedModelProbeService;
  cloudflareBinding?: FundedAiIdentity;
  isolatedChat?: IsolatedChatEnvelope;
  qualified?: QualifiedFundedService;
  now?: () => Date;
  upstreamPreferences?: AiFundedUpstreamPreferenceRepository;
}) {
  if (!options.repository || !options.db) throw new Error("Funded AI runtime dependencies are missing");
  if (options.platformSecret.length < 32) throw new Error("Funded AI runtime authentication is misconfigured");
  if (options.previewRuntimeSecret !== undefined
    && (options.previewRuntimeSecret.length < 32 || options.previewRuntimeSecret === options.platformSecret)) {
    throw new Error("Funded AI runtime authentication is misconfigured");
  }
  const now = options.now ?? (() => new Date());
  const isolatedChat = options.isolatedChat ? IsolatedChatEnvelopeSchema.parse(options.isolatedChat) : undefined;
  const app = new Hono();
  if (options.qualified) app.route('/qualified', createQualifiedFundedRuntimeRoutes({ service: options.qualified }));
  app.use("*", async (c, next) => {
    noStore(c);
    const parsedHandle = HandleSchema.safeParse(c.req.param("handle"));
    if (!parsedHandle.success) return c.json(safeError("invalid_request"), 400);
    return next();
  });
  app.post("/funded-credential", bodyLimit({ maxSize: RUNTIME_BODY_LIMIT }), async (c) => {
    const query = RuntimeQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!query.success) return c.json(safeError("invalid_request"), 400);
    let machine: Awaited<ReturnType<typeof getRunningUserMachineByHandle>>;
    try {
      machine = await authenticatedRuntimeMachine(c, options, query.data.runtimeSlot);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
    if (!machine) return c.json(safeError("unauthorized"), 401);
    const raw = await readStrictJson(c);
    const body = FundedAiRuntimeCredentialIssueRequestSchema.safeParse(raw);
    if (!body.success) return c.json(safeError("invalid_request"), 400);
    // A legacy `{}` body stays interactive and gets the legacy response shape.
    const explicitClass = typeof raw === "object" && raw !== null && "requestClass" in raw;
    try {
      const issued = await options.repository.issueRuntimeCredential({
        ownerId: machine.clerkUserId,
        machineId: machine.machineId,
        runtimeSlot: machine.runtimeSlot,
      }, explicitClass ? { requestClass: body.data.requestClass } : undefined);
      return c.json(issued, 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  app.post("/credit-usage", bodyLimit({ maxSize: RUNTIME_BODY_LIMIT }), async (c) => {
    c.header("Cache-Control", "no-store");
    const query = RuntimeQuerySchema.safeParse(c.req.query());
    if (!query.success || c.req.queries("runtimeSlot")?.length !== 1) return c.json(safeError("invalid_request"), 400);
    try {
      const machine = await authenticatedRuntimeMachine(c, options, query.data.runtimeSlot);
      if (!machine) return c.json(safeError("unauthorized"), 401);
      const range = CreditUsageIntervalSchema.safeParse(await readStrictJson(c));
      if (!range.success) return c.json(safeError("invalid_request"), 400);
      const identity = { ownerId: machine.clerkUserId, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot };
      const asOf = now().toISOString();
      if (range.data.fromDay > usageDay(asOf, range.data.timeZone)) return c.json(safeError("invalid_request"), 400);
      return c.json({ identity, usage: await readCreditUsage(options.db, identity, range.data, asOf) });
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  app.post("/funding-summary", bodyLimit({ maxSize: RUNTIME_BODY_LIMIT }), async (c) => {
    const query = RuntimeQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!query.success) return c.json(safeError("invalid_request"), 400);
    let machine: Awaited<ReturnType<typeof getRunningUserMachineByHandle>>;
    try {
      machine = await authenticatedRuntimeMachine(c, options, query.data.runtimeSlot);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
    if (!machine) return c.json(safeError("unauthorized"), 401);
    const body = FundedAiRuntimeFundingSummaryRequestSchema.safeParse(await readStrictJson(c));
    if (!body.success) return c.json(safeError("invalid_request"), 400);
    try {
      const identity = {
        ownerId: machine.clerkUserId,
        machineId: machine.machineId,
        runtimeSlot: machine.runtimeSlot,
      };
      // Verify live policy before allocating promotion credit. The grant itself
      // is owner/campaign idempotent, so refreshes and multiple runtimes cannot
      // mint it more than once.
      const readOnly = fundedReadinessPhase({ phase: isolatedChat?.target?.kind === "canonical_bot" ? isolatedChat : undefined, identity,
        runtimeTokenEpoch: machine.runtimeTokenEpoch,
        runtimeToken: runtimeVerificationToken(options, machine),
        phaseHint: c.req.header("x-matrix-isolated-chat-phase"), configDigest: c.req.header("x-matrix-isolated-chat-config"), now: now() });
      let summary = readOnly ? await options.repository.getCheckoutFundingSummary(identity,
        Date.now() + 5000, { ...body.data, projectExpiredCredit: true }) : await options.repository.getRuntimeFundingSummary(identity, body.data);
      if (!readOnly && machine.provisioningClass === "customer" && options.promotionalGrant?.enabled
        && summary.policy.enabled
        && summary.policy.allowedModelIds.length > 0
        && options.promotionalGrant.expiresAt > now().toISOString()) {
        await grantConfiguredPromotion(options.repository, identity, options.promotionalGrant);
        summary = await options.repository.getRuntimeFundingSummary(identity, body.data);
      }
      const upstreamPreference = body.data.includeUpstreamPreference
        ? await options.upstreamPreferences?.getPreferenceView(identity.ownerId, async (modelId) => {
            const observedAt = now();
            const unavailable = { ready: false, checkedAt: observedAt.toISOString(),
              staleAfter: new Date(observedAt.getTime() + 5_000).toISOString() };
            if (!options.routeProbes?.readCached) return unavailable;
            const deadlineAtMs = Date.now() + 1_500;
            try {
              return await beforeDeadline(options.routeProbes.readCached(modelId, {
                upstream: "aws_bedrock",
                signal: AbortSignal.timeout(1_500),
                deadlineAtMs,
              }), deadlineAtMs);
            } catch (error) {
              console.warn("[ai-funded-policy] Cached upstream health unavailable:",
                error instanceof Error ? error.name : typeof error);
              return unavailable;
            }
          }) ?? undefined
        : undefined;
      const schema = body.data.includeChatAvailability
        ? FundedAiRuntimeChatFundingSummaryResponseSchema : FundedAiRuntimeFundingSummaryResponseSchema;
      const allowedModelIds = summary.policy.allowedModelIds.filter(options.cloudflareBinding
        ? isFundedCloudflarePreviewCohortModel : model => !isFundedCloudflarePreviewModel(model));
      return c.json(schema.parse({
        contractVersion: 1,
        funding: { ...summary.funding,
          ...(c.req.header("x-matrix-daily-credit-spend") === "1"
            ? { spentTodayMicrousd: await readDailyCreditSpend(options.db, identity, summary.funding.asOf) } : {}),
          topUpEnabled: machine.provisioningClass === "customer" && options.topUpEnabled === true },
        policy: { ...summary.policy, allowedModelIds },
        ...(body.data.includeChatAvailability ? { chatAvailability: summary.chatAvailability } : {}),
        ...(upstreamPreference ? { upstreamPreference } : {}),
      }), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  app.post("/upstream-preference", bodyLimit({ maxSize: RUNTIME_BODY_LIMIT }), async (c) => {
    const query = RuntimeQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!query.success) return c.json(safeError("invalid_request"), 400);
    let machine: Awaited<ReturnType<typeof getRunningUserMachineByHandle>>;
    try { machine = await authenticatedRuntimeMachine(c, options, query.data.runtimeSlot); }
    catch (error) { return policyErrorResponse(c, error); }
    if (!machine) return c.json(safeError("unauthorized"), 401);
    const request = FundedAiUpstreamPreferenceUpdateRequestSchema.safeParse(await readStrictJson(c));
    if (!request.success) return c.json(safeError("invalid_request"), 400);
    if (!options.upstreamPreferences) return c.json(safeError("not_found"), 404);
    try {
      await options.upstreamPreferences.setPreference({
        ownerId: machine.clerkUserId,
        actorOwnerId: machine.clerkUserId,
        ...request.data,
      });
      const preference = await options.upstreamPreferences.getPreferenceView(machine.clerkUserId);
      if (!preference) return c.json(safeError("not_found"), 404);
      return c.json(FundedAiUpstreamPreferenceResponseSchema.parse({ contractVersion: 1, preference }), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  app.post("/route-readiness", bodyLimit({ maxSize: RUNTIME_BODY_LIMIT }), async (c) => {
    const query = RuntimeQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!query.success) return c.json(safeError("invalid_request"), 400);
    let machine: Awaited<ReturnType<typeof getRunningUserMachineByHandle>>;
    try { machine = await authenticatedRuntimeMachine(c, options, query.data.runtimeSlot); }
    catch (error) { return policyErrorResponse(c, error); }
    if (!machine) return c.json(safeError("unauthorized"), 401);
    const body = FundedAiRouteReadinessRequestSchema.safeParse(await readStrictJson(c));
    if (!body.success) return c.json(safeError("invalid_request"), 400);
    const receiptId = randomUUID();
    const trace = c.req.header("x-cloud-trace-context")?.split("/")[0];
    const traceId = /^[a-f0-9]{32}$/.test(trace ?? "") ? trace : undefined;
    let stage = "phase_binding", mode = "probe";
    const recordReceipt = (outcome: string, readyModelIds: string[] = []) => console.info(JSON.stringify({
      event: "funded_readiness_route_receipt", receiptId, ...(traceId ? { traceId } : {}), stage, mode, outcome, readyModelIds,
    }));
    const timeoutMs = body.data.modelId === JEV_MODEL_ID
      ? FUNDED_AI_READINESS_TIMEOUTS.jevRouteMs : FUNDED_AI_READINESS_TIMEOUTS.platformRouteMs;
    const deadlineAtMs = Date.now() + timeoutMs;
    const controller = new AbortController();
    const onRequestAbort = () => controller.abort();
    const deadlineTimer = setTimeout(onRequestAbort, timeoutMs);
    c.req.raw.signal.addEventListener("abort", onRequestAbort, { once: true });
    if (c.req.raw.signal.aborted) controller.abort();
    try {
      const identity = { ownerId: machine.clerkUserId, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot };
      const read = () => {
        if (controller.signal.aborted || pendingRouteFundingReads.size >= MAX_PENDING_ROUTE_FUNDING_READS) {
          throw new Error("Funded route funding reads saturated");
        }
        const pending = options.repository.getCheckoutFundingSummary(identity, deadlineAtMs);
        pendingRouteFundingReads.add(pending);
        void pending.then(() => { pendingRouteFundingReads.delete(pending); },
          () => { pendingRouteFundingReads.delete(pending); });
        return beforeDeadline(pending, deadlineAtMs);
      };
      const phase = isolatedChat;
      const cacheOnly = fundedReadinessPhase({ phase, identity, runtimeTokenEpoch: machine.runtimeTokenEpoch,
        runtimeToken: runtimeVerificationToken(options, machine),
        modelId: body.data.modelId, phaseHint: c.req.header("x-matrix-isolated-chat-phase"),
        configDigest: c.req.header("x-matrix-isolated-chat-config"), now: now() });
      mode = cacheOnly ? "cache_only" : "probe";
      stage = "funding_read";
      const first = await read();
      const firstNow = now().getTime();
      const expandedCatalog = c.req.header(FUNDED_AI_READINESS_CATALOG.header) === FUNDED_AI_READINESS_CATALOG.version;
      const bedrockCatalog = expandedCatalog && !options.cloudflareBinding && c.req.header(FUNDED_AI_READINESS_CATALOG.bedrockHeader)
        === FUNDED_AI_READINESS_CATALOG.bedrockVersion;
      const bedrockRoutingReceipt = bedrockCatalog && c.req.header(FUNDED_AI_READINESS_CATALOG.bedrockRoutingHeader)
        === FUNDED_AI_READINESS_CATALOG.bedrockRoutingVersion;
      const aggregateModels = bedrockCatalog ? [...new Set([
        ...FUNDED_PROBE_MODELS,
        ...((await options.upstreamPreferences?.getEntitledBedrockModelIds(identity.ownerId, bedrockRoutingReceipt)) ?? []),
      ])] : !expandedCatalog ? FUNDED_AI_LEGACY_READINESS_MODEL_IDS
        : options.cloudflareBinding ? FUNDED_CLOUDFLARE_PREVIEW_COHORT_MODEL_IDS : FUNDED_PROBE_MODELS;
      const requestedModels = body.data.modelId === JEV_MODEL_ID ? [JEV_MODEL_ID] : aggregateModels;
      const maxModels = FUNDED_AI_READINESS_CATALOG.maxModels
        + (bedrockCatalog ? FUNDED_AI_READINESS_CATALOG.maxBedrockModels : 0);
      const eligible = first.policy.enabled && Date.parse(first.policy.checkedAt) <= firstNow
        && Date.parse(first.policy.staleAfter) > firstNow && first.funding.remainingBudgetMicrousd > 0
        ? requestedModels.filter(model => first.policy.allowedModelIds.includes(model)
          && (!options.cloudflareBinding || isFundedCloudflarePreviewCohortModel(model))
          && (!cacheOnly || model === phase!.modelId))
          .slice(0, maxModels) : [];
      if (Date.now() >= deadlineAtMs) throw new Error("Funded route readiness timed out");
      stage = "model_health";
      // This set contains only the bounded, eligible model IDs from this request.
      const bedrockObservations = new Set<string>();
      const observations = options.routeProbes
        ? await observeFundedModelRoutes(eligible, async (model, call) => {
          const observe = cacheOnly
            ? options.routeProbes!.readCached?.bind(options.routeProbes)
              ?? (() => Promise.resolve({ ready: false, checkedAt: now().toISOString(),
                staleAfter: new Date(now().getTime() + 5000).toISOString() }))
            : options.routeProbes!.probe.bind(options.routeProbes);
          const baseCall = { ...call, receiptId,
            ...(model === JEV_MODEL_ID ? { runtime: { identity, globalRevision: first.policy.globalRevision,
              runtimeRevision: first.policy.runtimeRevision } } : {}) };
          // Static probe models execute through their fixed Cloudflare paths;
          // only dedicated custom models can derive readiness from Bedrock.
          const hasCloudflareExecutionPath = FUNDED_PROBE_MODELS.some(cloudflareModel => cloudflareModel === model);
          if (bedrockCatalog && model !== JEV_MODEL_ID && !hasCloudflareExecutionPath && options.upstreamPreferences) {
            const resolved = await options.upstreamPreferences.resolveUpstreamForReadiness(
              { ownerId: identity.ownerId, modelId: model },
              bedrockModelId => observe(bedrockModelId, { ...baseCall, upstream: "aws_bedrock" }),
            );
            if (resolved.selection.upstream === "aws_bedrock" && resolved.bedrockProbe) {
              bedrockObservations.add(model);
              return resolved.bedrockProbe;
            }
          }
          return observe(model, baseCall);
        }, { signal: controller.signal, deadlineAtMs })
        : [];
      // An upstream probe is asynchronous. Re-read exact owner policy and ledger
      // before returning any model as ready; do not reuse an old authorization.
      stage = "fresh_funding_read";
      const latest = await read();
      const prefersBedrock = bedrockRoutingReceipt
        && await options.upstreamPreferences?.usesCustomerBedrockDefault(identity.ownerId);
      const checked = now();
      const current = checked.getTime();
      const unchanged = (!cacheOnly || (current >= Date.parse(phase!.startsAt) && current < Date.parse(phase!.expiresAt))) && latest.policy.enabled && latest.funding.remainingBudgetMicrousd > 0
        && latest.policy.globalRevision === first.policy.globalRevision
        && latest.policy.runtimeRevision === first.policy.runtimeRevision
        && latest.policy.allowedModelIds.length === first.policy.allowedModelIds.length
        && latest.policy.allowedModelIds.every((id) => first.policy.allowedModelIds.includes(id))
        && Date.parse(latest.policy.checkedAt) <= current && Date.parse(latest.policy.staleAfter) > current;
      const healthyObservations = unchanged ? observations.filter(({ model, result }) =>
        result.ready && Date.parse(result.checkedAt) <= current && Date.parse(result.staleAfter) > current
          && latest.policy.allowedModelIds.includes(model)) : [];
      const preferredObservations = prefersBedrock
        ? healthyObservations.filter(({ model }) => bedrockObservations.has(model))
        : [];
      const readyObservations = preferredObservations.length ? preferredObservations : healthyObservations;
      const readyModelIds = readyObservations.map(({ model }) => model);
      // A failed peer's short negative-cache TTL is not evidence for the
      // successful models in this receipt. Only their current observations
      // constrain its validity; empty receipts retain a short retry horizon.
      const earliestObservation = readyObservations.length > 0
        ? Math.min(...readyObservations.map(({ result }) => Date.parse(result.staleAfter))) : current + 5_000;
      const staleAfter = Math.min(current + 30_000, Date.parse(latest.policy.staleAfter), earliestObservation, cacheOnly ? Date.parse(phase!.expiresAt) : Infinity);
      stage = "receipt";
      if (staleAfter <= current) { recordReceipt("expired_receipt"); return c.json(safeError("unavailable"), 503); }
      recordReceipt(readyModelIds.length > 0 ? "ready" : eligible.length === 0 ? "empty_no_eligible_models"
        : !unchanged ? "empty_current_owner_guard" : "empty_no_current_health", readyModelIds);
      return c.json(FundedAiRouteReadinessReceiptSchema.parse({
        contractVersion: 1,
        globalRevision: latest.policy.globalRevision,
        runtimeRevision: latest.policy.runtimeRevision,
        checkedAt: checked.toISOString(), staleAfter: new Date(staleAfter).toISOString(), readyModelIds,
        ...(bedrockRoutingReceipt ? { bedrockReadyModelIds: readyModelIds.filter(id => bedrockObservations.has(id)) } : {}),
      }), 200);
    } catch (error) { recordReceipt("error"); return policyErrorResponse(c, error); }
    finally {
      clearTimeout(deadlineTimer);
      c.req.raw.signal.removeEventListener("abort", onRequestAbort);
      controller.abort();
    }
  });
  return app;
}

async function grantConfiguredPromotion(
  repository: AiFundedPolicyRepository,
  identity: { ownerId: string; machineId: string; runtimeSlot: string },
  promotion: Extract<AiFundedPromotionalGrantConfig, { enabled: true }>,
) {
  const idempotencyDigest = createHash("sha256")
    .update(`${promotion.campaignId}\0${identity.ownerId}`)
    .digest("hex");
  return repository.grantCredit({
    entryId: `promotion:${idempotencyDigest}`,
    identity,
    kind: "promotional_grant",
    amountMicrousd: promotion.amountMicrousd,
    sourceReference: promotion.campaignId,
    expiresAt: promotion.expiresAt,
  });
}

export function createAiFundedOperatorRoutes(options: {
  db: PlatformDB;
  operatorSecret: string;
  repository: AiFundedPolicyRepository;
  promotionalGrant: AiFundedPromotionalGrantConfig;
  now?: () => Date;
}) {
  if (!options.repository || !options.db) throw new Error("Funded AI operator dependencies are missing");
  if (options.operatorSecret.length < 32) throw new Error("Funded AI operator authentication is misconfigured");
  const now = options.now ?? (() => new Date());
  const app = new Hono();
  app.use("*", async (c, next) => {
    noStore(c);
    const authorization = c.req.header("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
    if (!timingSafeTokenEquals(token, options.operatorSecret)) {
      return c.json(safeError("unauthorized"), 401);
    }
    return next();
  });

  const runtimePolicyResponse = (policy: Awaited<ReturnType<AiFundedPolicyRepository["getRuntimePolicy"]>>) =>
    FundedAiOperatorRuntimePolicyResponseSchema.parse({
      contractVersion: 1,
      policy: {
        enabled: policy.enabled,
        revision: policy.revision,
        allowedModelIds: policy.allowedModelIds,
        monthlyBudgetMicrousd: policy.monthlyBudgetMicrousd,
        expiresAt: policy.expiresAt,
        updatedAt: policy.updatedAt,
      },
    });

  const globalPolicyQuery = z.object({ includeDefaultUpstream: z.literal("1").optional() }).strict();
  const globalPolicyResponse = (
    { defaultUpstream, ...policy }: Awaited<ReturnType<AiFundedPolicyRepository["getGlobalPolicy"]>>,
    includeDefaultUpstream: boolean,
  ) => FundedAiOperatorGlobalPolicyResponseSchema.parse({
    contractVersion: 1,
    policy: { ...policy, ...(includeDefaultUpstream ? { defaultUpstream } : {}) },
  });

  app.get("/global-policy", async (c) => {
    const params = new URL(c.req.url).searchParams;
    const query = globalPolicyQuery.safeParse(Object.fromEntries(params));
    if (params.size > 1 || !query.success) return c.json(safeError("invalid_request"), 400);
    try {
      const policy = await options.repository.getGlobalPolicy();
      return c.json(globalPolicyResponse(policy, Boolean(query.data.includeDefaultUpstream)), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });

  app.get("/runtimes/:handle/policy", async (c) => {
    const handle = HandleSchema.safeParse(c.req.param("handle"));
    const query = EmptyQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!handle.success || !query.success) return c.json(safeError("invalid_request"), 400);
    try {
      const machine = await getRunningUserMachineByHandle(options.db, handle.data);
      if (!machine) return c.json(safeError("not_found"), 404);
      const policy = await options.repository.getRuntimePolicy({
        ownerId: machine.clerkUserId,
        machineId: machine.machineId,
        runtimeSlot: machine.runtimeSlot,
      });
      return c.json(runtimePolicyResponse(policy), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });

  app.put("/global-policy", bodyLimit({ maxSize: RELAY_BODY_LIMIT }), async (c) => {
    const params = new URL(c.req.url).searchParams;
    const query = globalPolicyQuery.safeParse(Object.fromEntries(params));
    const request = FundedAiOperatorGlobalPolicyUpdateRequestSchema.safeParse(await readStrictJson(c));
    if (params.size > 1 || !query.success || !request.success) return c.json(safeError("invalid_request"), 400);
    try {
      const policy = await options.repository.updateGlobalPolicy(request.data);
      return c.json(globalPolicyResponse(policy, Boolean(query.data.includeDefaultUpstream || request.data.defaultUpstream)), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });

  app.put("/runtimes/:handle/policy", bodyLimit({ maxSize: RELAY_BODY_LIMIT }), async (c) => {
    const handle = HandleSchema.safeParse(c.req.param("handle"));
    const query = EmptyQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    const request = FundedAiOperatorRuntimePolicyUpdateRequestSchema.safeParse(await readStrictJson(c));
    if (!handle.success || !query.success || !request.success) return c.json(safeError("invalid_request"), 400);
    try {
      const machine = await getRunningUserMachineByHandle(options.db, handle.data);
      if (!machine) return c.json(safeError("not_found"), 404);
      const updated = await options.repository.setRuntimePolicy({
        identity: {
          ownerId: machine.clerkUserId,
          machineId: machine.machineId,
          runtimeSlot: machine.runtimeSlot,
        },
        ...request.data,
      });
      return c.json(runtimePolicyResponse(updated), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });

  app.post("/execution-recovery/batch", bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    const request = FundedAiExecutionRecoveryBatchRequestSchema.safeParse(await readStrictJson(c));
    if (!request.success || !EmptyQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams)).success) return c.json(safeError("invalid_request"), 400);
    try { return c.json(await options.repository.releaseExecutionAdmissionBatch(request.data), 200); }
    catch (error) { return policyErrorResponse(c, error); }
  });

  app.post("/runtimes/:handle/policy-execution-release", bodyLimit({ maxSize: RELAY_BODY_LIMIT }), async (c) => {
    const handle = HandleSchema.safeParse(c.req.param("handle"));
    const query = EmptyQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    const request = FundedAiExecutionRecoveryRequestSchema.safeParse(await readStrictJson(c));
    if (!handle.success || !query.success || !request.success
      || Date.parse(request.data.localRunEndedAt) > now().getTime()) return c.json(safeError("invalid_request"), 400);
    try {
      const machine = await getRunningUserMachineByHandle(options.db, handle.data);
      if (!machine) return c.json(safeError("not_found"), 404);
      return c.json(await options.repository.releaseExecutionAdmission({
        ownerId: machine.clerkUserId, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot,
      }, request.data), 200);
    } catch (error) { return policyErrorResponse(c, error); }
  });

  app.post("/runtimes/:handle/promotional-grant", bodyLimit({ maxSize: RUNTIME_BODY_LIMIT }), async (c) => {
    const handle = HandleSchema.safeParse(c.req.param("handle"));
    const query = EmptyQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    const body = EmptyBodySchema.safeParse(await readStrictJson(c));
    if (!handle.success || !query.success || !body.success) return c.json(safeError("invalid_request"), 400);
    if (!options.promotionalGrant.enabled) return c.json(safeError("access_disabled"), 403);
    const createdAt = now().toISOString();
    if (options.promotionalGrant.expiresAt <= createdAt) return c.json(safeError("access_disabled"), 403);
    try {
      const machine = await getRunningUserMachineByHandle(options.db, handle.data);
      if (!machine) return c.json(safeError("not_found"), 404);
      const identity = {
        ownerId: machine.clerkUserId,
        machineId: machine.machineId,
        runtimeSlot: machine.runtimeSlot,
      };
      const grant = await grantConfiguredPromotion(
        options.repository,
        identity,
        options.promotionalGrant,
      );
      return c.json(FundedAiPromotionalGrantResponseSchema.parse({
        contractVersion: 1,
        grant: {
          kind: "promotional",
          amountMicrousd: grant.amountMicrousd,
          expiresAt: grant.expiresAt,
          createdAt: grant.createdAt,
          status: "active",
        },
      }), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  return app;
}

export function createAiFundedRelayRoutes(options: {
  relayControlToken: string;
  repository: AiFundedPolicyRepository;
  listPricingReviews?: () => Promise<FundedAiPricingReview[]>;
  invalidatePricingRoute?: (modelId: string, version: string, observedAt: Date) => Promise<void>;
  qualified?: QualifiedFundedService;
  upstreamPreferences?: AiFundedUpstreamPreferenceRepository;
}) {
  if (!options.repository) throw new Error("Funded AI relay dependencies are missing");
  if (options.relayControlToken.length < 32) throw new Error("Funded AI relay authentication is misconfigured");
  const app = new Hono();
  if (options.qualified) app.route('/qualified', createQualifiedFundedRelayRoutes({ service: options.qualified, controlToken: options.relayControlToken }));
  app.use("*", async (c, next) => {
    noStore(c);
    const authorization = c.req.header("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
    if (!timingSafeTokenEquals(token, options.relayControlToken)) {
      return c.json(safeError("unauthorized"), 401);
    }
    return next();
  });
  const listPricingReviews = options.listPricingReviews;
  if (listPricingReviews) {
    app.get("/pricing-reviews", async (c) => {
      try {
        const reviews = await listPricingReviews();
        return c.json(FundedAiPricingReviewSnapshotSchema.parse({ contractVersion: 1, reviews }), 200);
      } catch (error) {
        return policyErrorResponse(c, error);
      }
    });
  }
  const invalidatePricingRoute = options.invalidatePricingRoute;
  if (invalidatePricingRoute) {
    app.post("/pricing-route-failure", bodyLimit({ maxSize: RUNTIME_BODY_LIMIT }), async (c) => {
      const failure = FundedAiPricingRouteFailureSchema.safeParse(await readStrictJson(c));
      if (!failure.success) return c.json(safeError("invalid_request"), 400);
      const observedAt = new Date(failure.data.observedAt);
      const ageMs = Date.now() - observedAt.getTime();
      if (ageMs < -5_000 || ageMs > 5 * 60_000) return c.json(safeError("invalid_request"), 400);
      try {
        await invalidatePricingRoute(failure.data.modelId, failure.data.version, observedAt);
        return c.body(null, 204);
      } catch (error) {
        return policyErrorResponse(c, error);
      }
    });
  }
  app.post("/authorize", bodyLimit({ maxSize: RELAY_BODY_LIMIT }), async (c) => {
    const request = FundedAiAuthorizationRequestSchema.safeParse(await readStrictJson(c));
    if (!request.success) return c.json(safeError("invalid_request"), 400);
    try {
      if (isFundedThirdPartyPreviewModel(request.data.modelId)) return c.json(safeError("model_not_allowed"), 403);
      return c.json(await options.repository.authorize(request.data), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  app.post("/check", bodyLimit({ maxSize: RELAY_BODY_LIMIT }), async (c) => {
    const request = FundedAiPolicyCheckRequestSchema.safeParse(await readStrictJson(c));
    if (!request.success) return c.json(safeError("invalid_request"), 400);
    try {
      if (isFundedThirdPartyPreviewModel(request.data.modelId)) return c.json(safeError("model_not_allowed"), 403);
      const checked = await options.repository.checkPolicy(request.data);
      const { upstreamSelectionVersion } = request.data;
      const upstreamSelection = upstreamSelectionVersion === FUNDED_AI_PINNED_BEDROCK_VERSION
        && options.upstreamPreferences
        ? await options.upstreamPreferences.resolveUpstream({
            ownerId: checked.identity.ownerId,
            modelId: request.data.modelId,
          })
        : undefined;
      return c.json(FundedAiPolicyCheckResponseSchema.parse({
        ...checked,
        ...(upstreamSelectionVersion ? { upstreamSelectionVersion } : {}),
        ...(upstreamSelection ? { upstreamSelection } : {}),
      }), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  app.post("/settle", bodyLimit({ maxSize: RELAY_BODY_LIMIT }), async (c) => {
    const request = FundedAiSettlementRequestSchema.safeParse(await readStrictJson(c));
    if (!request.success) return c.json(safeError("invalid_request"), 400);
    try {
      return c.json(await options.repository.settleReservation(request.data), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  app.post("/terminal", bodyLimit({ maxSize: RELAY_BODY_LIMIT }), async (c) => {
    const request = FundedAiTerminalOutcomeRequestSchema.safeParse(await readStrictJson(c));
    if (!request.success) return c.json(safeError("invalid_request"), 400);
    try { return c.json(await options.repository.recordTerminalOutcome(request.data), 200); }
    catch (error) { return policyErrorResponse(c, error); }
  });
  app.post("/finalize", bodyLimit({ maxSize: RELAY_BODY_LIMIT }), async (c) => {
    const request = FundedAiFinalizationRequestSchema.safeParse(await readStrictJson(c));
    if (!request.success) return c.json(safeError("invalid_request"), 400);
    try {
      return c.json(await options.repository.finalizeReservation(request.data), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  app.post("/start", bodyLimit({ maxSize: RELAY_BODY_LIMIT }), async (c) => {
    const request = FundedAiStartRequestSchema.safeParse(await readStrictJson(c));
    if (!request.success) return c.json(safeError("invalid_request"), 400);
    try {
      return c.json(await options.repository.startReservation(request.data), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  app.post("/release", bodyLimit({ maxSize: RELAY_BODY_LIMIT }), async (c) => {
    const request = FundedAiReleaseRequestSchema.safeParse(await readStrictJson(c));
    if (!request.success) return c.json(safeError("invalid_request"), 400);
    try {
      return c.json(await options.repository.releaseReservation(request.data), 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  app.post("/reservations/cleanup", bodyLimit({ maxSize: RUNTIME_BODY_LIMIT }), async (c) => {
    const request = CleanupBodySchema.safeParse(await readStrictJson(c));
    if (!request.success) return c.json(safeError("invalid_request"), 400);
    try {
      return c.json({ processed: await options.repository.cleanupExpiredReservations(request.data) }, 200);
    } catch (error) {
      return policyErrorResponse(c, error);
    }
  });
  return app;
}
