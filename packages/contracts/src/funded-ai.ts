import { z } from "zod/v4";
import { canonicalReferenceId } from "#canonical-chat-primitives";
import { IsoTimestampSchema, ProviderModelReferenceSchema } from "#contract-primitives";
import { JEV_MODEL_ID, JEV_PRICING_VERSION, JevProvenanceSchema } from "#jev";
import { PRIVATE_PREVIEW_HANDLE_PATTERN } from "#private-preview";
import {
  INKLING_2_SMALL_MODEL_ID, LEGACY_MANAGED_WORKERS_AI_MODEL_IDS, isManagedWorkersAiModel, type ManagedWorkersAiModelId,
} from "#funded-workers-models";
export * from "#funded-ai-execution-recovery";
export * from "#funded-workers-models";

export const GOOGLE_GEMINI_38_FLASH_MODEL_ID = "google/gemini-3.8-flash" as const;
export const GOOGLE_GEMINI_38_FLASH_PREVIEW_MAX_OUTPUT_TOKENS = 2_048;
export const MOONSHOT_KIMI_K31_PRO_MODEL_ID = "moonshotai/kimi-k3.1-pro" as const;
export const MOONSHOT_KIMI_K31_PRO_PREVIEW_MAX_OUTPUT_TOKENS = 2_048;
export const ALIBABA_QWEN_37_PLUS_MODEL_ID = "alibaba/qwen3.7-plus" as const;
export const ALIBABA_QWEN_37_PLUS_PREVIEW_MAX_OUTPUT_TOKENS = 2_048;

export type FundedThirdPartyPreviewModelId =
  | typeof GOOGLE_GEMINI_38_FLASH_MODEL_ID
  | typeof MOONSHOT_KIMI_K31_PRO_MODEL_ID
  | typeof ALIBABA_QWEN_37_PLUS_MODEL_ID;

export function isFundedThirdPartyPreviewModel(id: string): id is FundedThirdPartyPreviewModelId {
  return id === GOOGLE_GEMINI_38_FLASH_MODEL_ID || id === MOONSHOT_KIMI_K31_PRO_MODEL_ID || id === ALIBABA_QWEN_37_PLUS_MODEL_ID;
}

export function isManagedFundedOpenAiModel(id: string): id is ManagedWorkersAiModelId | FundedThirdPartyPreviewModelId {
  return isFundedThirdPartyPreviewModel(id) || isManagedWorkersAiModel(id);
}

export const FUNDED_CLOUDFLARE_PREVIEW_MODEL_IDS = [
  INKLING_2_SMALL_MODEL_ID,
  MOONSHOT_KIMI_K31_PRO_MODEL_ID,
  GOOGLE_GEMINI_38_FLASH_MODEL_ID,
  ALIBABA_QWEN_37_PLUS_MODEL_ID,
] as const;

// This allowlist is also the upstream dispatch boundary. Keep third-party
// IDs in the catalog for saved references, but only admit a route once its
// upstream transport and credentials are verified to enforce zero retention.
export const FUNDED_CLOUDFLARE_PREVIEW_COHORT_MODEL_IDS = [
  "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
  "@cf/zai-org/glm-5.3",
  "@cf/qwen/qwen3.8-27b",
  INKLING_2_SMALL_MODEL_ID,
] as const;

export type FundedCloudflarePreviewModelId = typeof FUNDED_CLOUDFLARE_PREVIEW_MODEL_IDS[number];

export function isFundedCloudflarePreviewModel(id: string): id is FundedCloudflarePreviewModelId {
  return (FUNDED_CLOUDFLARE_PREVIEW_MODEL_IDS as readonly string[]).includes(id);
}

export function isFundedCloudflarePreviewCohortModel(id: string): boolean {
  return (FUNDED_CLOUDFLARE_PREVIEW_COHORT_MODEL_IDS as readonly string[]).includes(id);
}

export function loadFundedCloudflarePreviewBinding(env: Readonly<Record<string, string | undefined>>): FundedAiIdentity | undefined {
  const raw = env.MATRIX_FUNDED_AI_CLOUDFLARE_PREVIEW_BINDING;
  if (raw === undefined) return undefined;
  if (raw.length > 1024) throw new Error("Cloudflare funded Preview binding is invalid");
  let input: unknown;
  try {
    input = JSON.parse(raw) as unknown;
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error("Cloudflare funded Preview binding is invalid");
  }
  const binding = FundedAiIdentitySchema.safeParse(input);
  if (!binding.success || !PRIVATE_PREVIEW_HANDLE_PATTERN.test(binding.data.runtimeSlot)) {
    throw new Error("Cloudflare funded Preview binding is invalid");
  }
  return binding.data;
}

export function matchesFundedCloudflarePreviewBinding(
  binding: FundedAiIdentity | undefined, identity: FundedAiIdentity,
): boolean {
  return binding !== undefined && binding.ownerId === identity.ownerId
    && binding.machineId === identity.machineId && binding.runtimeSlot === identity.runtimeSlot;
}

export const FUNDED_AI_AUDIENCE = "matrix-funded-relay" as const;
export const FUNDED_AI_SCOPE = "ai:invoke" as const;
export const FUNDED_AI_UPSTREAM_SELECTION_VERSION = 1 as const;
export const FUNDED_AI_PINNED_BEDROCK_VERSION = 2 as const;
const UpstreamSelectionVersionSchema = z.union([
  z.literal(FUNDED_AI_UPSTREAM_SELECTION_VERSION), z.literal(FUNDED_AI_PINNED_BEDROCK_VERSION),
]);
export const FundedBedrockRouteFingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const FundedAiUpstreamPreferenceValueSchema = z.enum(["cloudflare", "aws_bedrock"]);
export const FundedAiResolvedUpstreamSchema = z.enum([
  "cloudflare_anthropic",
  "cloudflare_workers_ai",
  "aws_bedrock",
]);

export const FundedAiUpstreamSelectionSchema = z.object({
  upstream: FundedAiUpstreamPreferenceValueSchema,
  preferenceRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  checkedAt: IsoTimestampSchema,
  staleAfter: IsoTimestampSchema,
  proof: z.string().regex(/^[a-f0-9]{64}$/),
  bedrockRouteFingerprint: FundedBedrockRouteFingerprintSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.upstream !== "aws_bedrock" && value.bedrockRouteFingerprint !== undefined) {
    ctx.addIssue({ code: "custom", path: ["bedrockRouteFingerprint"], message: "Route fingerprint requires Bedrock" });
  }
  const checked = Date.parse(value.checkedAt);
  const stale = Date.parse(value.staleAfter);
  if (stale <= checked || stale - checked > 30_000) {
    ctx.addIssue({ code: "custom", path: ["staleAfter"], message: "Upstream selection freshness is invalid" });
  }
});

export const FundedAiUpstreamPreferenceSchema = z.object({
  selectedUpstream: FundedAiUpstreamPreferenceValueSchema,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  updatedAt: IsoTimestampSchema.nullable(),
  validThrough: IsoTimestampSchema,
}).strict();

export const FundedAiUpstreamPreferenceViewSchema = FundedAiUpstreamPreferenceSchema.extend({
  effectiveUpstream: FundedAiUpstreamPreferenceValueSchema,
  /** Exact platform-qualified models currently dispatching through Bedrock. Absent from legacy responses. */
  effectiveBedrockModelIds: z.array(ProviderModelReferenceSchema).max(8)
    .refine((models) => new Set(models).size === models.length, "Model IDs must be unique")
    .optional(),
}).strict().superRefine((value, ctx) => {
  const modelIds = value.effectiveBedrockModelIds ?? [];
  if (value.effectiveUpstream === "cloudflare" && modelIds.length > 0) {
    ctx.addIssue({ code: "custom", path: ["effectiveBedrockModelIds"], message: "Cloudflare cannot expose effective Bedrock models" });
  }
  if (value.effectiveUpstream === "aws_bedrock" && value.effectiveBedrockModelIds !== undefined && modelIds.length === 0) {
    ctx.addIssue({ code: "custom", path: ["effectiveBedrockModelIds"], message: "Effective Bedrock routing requires a model" });
  }
});

export const FundedAiUpstreamPreferenceUpdateRequestSchema = z.object({
  idempotencyKey: canonicalReferenceId(128),
  expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
  selectedUpstream: FundedAiUpstreamPreferenceValueSchema,
}).strict();

export const FundedAiUpstreamPreferenceResponseSchema = z.object({
  contractVersion: z.literal(1),
  preference: FundedAiUpstreamPreferenceViewSchema,
}).strict();

// Generic relay readiness includes scale-from-zero startup and the relay's
// bounded 25s generation. Keep 2s for relay transport/startup, then leave time
// for budget admission, owner-policy rereads,
// and transport at each outer boundary; credential/funding requests stay 5s.
export const FUNDED_AI_READINESS_TIMEOUTS = Object.freeze({
  relayUpstreamProbeMs: 25_000,
  relayProbeMs: 27_000,
  platformRouteMs: 29_000,
  gatewayRequestMs: 30_000,
  gatewayObservationMs: 31_000,
  rendererRequestMs: 32_000,
  // Jev readiness is owner-funded: cold-start + inference + exact settlement
  // and policy reread must finish before the temporary credential is revoked.
  jevProbeMs: 20_000,
  jevRouteMs: 24_000,
  jevGatewayRequestMs: 25_000,
  jevObservationMs: 26_000,
});

// Checkout clients have a total cutoff distinct from readiness. Stripe keeps
// its existing 10s per-attempt timeout and SDK retries; an interrupted client
// may leave an idempotent claim for deliberate reuse, never an automatic retry.
export const FUNDED_AI_CHECKOUT_TIMEOUT_MS = 30_000;

const RevisionSchema = z.number().int().nonnegative();
const RuntimeSlotSchema = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/);
const UniqueModelIdsSchema = z.array(ProviderModelReferenceSchema).max(64)
  .refine((models) => new Set(models).size === models.length, "Model IDs must be unique");
const TokenIdSchema = canonicalReferenceId(80);
const MicrousdSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const PreviewRequestQuotaSchema = z.object({
  mode: z.literal("preview"),
  requestLimit: z.number().int().min(1).max(100),
  requestsUsed: z.number().int().nonnegative().max(100),
  requestsRemaining: z.number().int().nonnegative().max(100),
  maxConcurrency: z.literal(1),
  expiresAt: IsoTimestampSchema,
}).strict().superRefine((quota, ctx) => {
  if (quota.requestsUsed + quota.requestsRemaining !== quota.requestLimit) {
    ctx.addIssue({ code: "custom", path: ["requestsRemaining"], message: "Preview quota counters are inconsistent" });
  }
});
const OpaqueCredentialSchema = z.string()
  .min(64)
  .max(256)
  .regex(/^sk-matrix-funded-[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}\.[A-Za-z0-9_-]{43}$/);
const UpstreamReferenceSchema = z.string().min(1).max(2_048)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/);
const ResolvedModelReferenceSchema = z.string().min(1).max(2_048)
  .regex(/^@?[A-Za-z0-9][A-Za-z0-9._:/-]*$/);

/** Content-free evidence attached by the trusted relay to exact settlement. */
export const FundedAiUpstreamProvenanceSchema = z.object({
  upstream: z.enum(["cloudflare_anthropic", "cloudflare_workers_ai", "aws_bedrock"]),
  routeId: z.string().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/),
  resolvedModel: ResolvedModelReferenceSchema,
  inferenceProfile: UpstreamReferenceSchema.optional(),
  region: z.string().min(3).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+){2,5}$/).optional(),
  pricingVersion: z.string().min(1).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
  providerRequestId: UpstreamReferenceSchema.optional(),
  bedrockRouteFingerprint: FundedBedrockRouteFingerprintSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.upstream !== "aws_bedrock" && value.bedrockRouteFingerprint !== undefined) {
    ctx.addIssue({ code: "custom", path: ["bedrockRouteFingerprint"], message: "Route fingerprint requires Bedrock" });
  }
  if (value.upstream === "aws_bedrock" && (!value.inferenceProfile || !value.region)) {
    ctx.addIssue({ code: "custom", message: "Bedrock provenance requires an inference profile and region" });
  }
});

export const FundedAiIdentitySchema = z.object({
  ownerId: canonicalReferenceId(160),
  machineId: canonicalReferenceId(160),
  runtimeSlot: RuntimeSlotSchema,
}).strict();

export const FundedAiGlobalPolicySchema = z.object({
  enabled: z.boolean(),
  revision: RevisionSchema,
  allowedModelIds: UniqueModelIdsSchema,
  updatedAt: IsoTimestampSchema,
  defaultUpstream: FundedAiUpstreamPreferenceValueSchema.optional(),
}).strict();

export const FundedAiOperatorGlobalPolicyUpdateRequestSchema = z.object({
  expectedRevision: RevisionSchema.max(Number.MAX_SAFE_INTEGER - 1),
  enabled: z.boolean(),
  allowedModelIds: UniqueModelIdsSchema,
  defaultUpstream: FundedAiUpstreamPreferenceValueSchema.optional(),
}).strict();

export const FundedAiOperatorGlobalPolicyResponseSchema = z.object({
  contractVersion: z.literal(1),
  policy: FundedAiGlobalPolicySchema,
}).strict();

export const FundedAiOperatorRuntimePolicyUpdateRequestSchema = z.object({
  expectedRevision: RevisionSchema.max(Number.MAX_SAFE_INTEGER - 1),
  enabled: z.boolean(),
  allowedModelIds: UniqueModelIdsSchema,
  monthlyBudgetMicrousd: MicrousdSchema,
  expiresAt: IsoTimestampSchema.nullable(),
}).strict();

export const FundedAiOperatorRuntimePolicyResponseSchema = z.object({
  contractVersion: z.literal(1),
  policy: z.object({
    enabled: z.boolean(),
    revision: RevisionSchema,
    allowedModelIds: UniqueModelIdsSchema,
    monthlyBudgetMicrousd: MicrousdSchema,
    expiresAt: IsoTimestampSchema.nullable(),
    updatedAt: IsoTimestampSchema,
  }).strict(),
}).strict();

export const FundedAiPromotionalGrantResponseSchema = z.object({
  contractVersion: z.literal(1),
  grant: z.object({
    kind: z.literal("promotional"),
    amountMicrousd: MicrousdSchema.min(1),
    expiresAt: IsoTimestampSchema,
    createdAt: IsoTimestampSchema,
    status: z.literal("active"),
  }).strict(),
}).strict().superRefine((value, ctx) => {
  if (Date.parse(value.grant.expiresAt) <= Date.parse(value.grant.createdAt)) {
    ctx.addIssue({ code: "custom", path: ["grant", "expiresAt"], message: "Promotional grant must expire after creation" });
  }
});

export const FundedAiEffectivePolicySchema = z.object({
  enabled: z.boolean(),
  globalRevision: RevisionSchema,
  runtimeRevision: RevisionSchema,
  allowedModelIds: UniqueModelIdsSchema,
  monthlyBudgetMicrousd: MicrousdSchema,
  checkedAt: IsoTimestampSchema,
  staleAfter: IsoTimestampSchema,
}).strict().superRefine((value, ctx) => {
  if (Date.parse(value.staleAfter) <= Date.parse(value.checkedAt)) {
    ctx.addIssue({ code: "custom", path: ["staleAfter"], message: "Policy freshness must end after it was checked" });
  }
  if (Date.parse(value.staleAfter) - Date.parse(value.checkedAt) > 5 * 60_000) {
    ctx.addIssue({ code: "custom", path: ["staleAfter"], message: "Policy freshness window is too long" });
  }
  if (!value.enabled && value.allowedModelIds.length > 0) {
    ctx.addIssue({ code: "custom", path: ["allowedModelIds"], message: "Disabled policy cannot allow models" });
  }
});

export const FundedAiRequestClassSchema = z.enum(["interactive", "background"]);
export const FundedAiClaimKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);

export const FUNDED_AI_RELAY_CANDIDATE = {
  header: "x-matrix-funded-relay-candidate",
  version: "1",
} as const;

/** Legacy gateways send `{}`; that remains interactive during rollout. */
export const FundedAiRuntimeCredentialIssueRequestSchema = z.object({
  requestClass: FundedAiRequestClassSchema.default("interactive"),
}).strict();

export const FundedAiRuntimeCredentialIssueResponseSchema = z.object({
  contractVersion: z.literal(1),
  credential: z.object({
    token: OpaqueCredentialSchema,
    tokenId: TokenIdSchema,
    audience: z.literal(FUNDED_AI_AUDIENCE),
    scope: z.literal(FUNDED_AI_SCOPE),
    issuedAt: IsoTimestampSchema,
    expiresAt: IsoTimestampSchema,
  }).strict(),
  identity: FundedAiIdentitySchema,
  policy: FundedAiEffectivePolicySchema,
  /** Returned only when the request named a class, so strict legacy parsers keep working. */
  requestClass: FundedAiRequestClassSchema.optional(),
  relaySourceSha: z.string().regex(/^[a-f0-9]{40}$/).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.relaySourceSha && value.requestClass !== "interactive") {
    ctx.addIssue({ code: "custom", path: ["relaySourceSha"], message: "Only interactive credentials can use a candidate relay" });
  }
  if (Date.parse(value.credential.expiresAt) <= Date.parse(value.credential.issuedAt)) {
    ctx.addIssue({ code: "custom", path: ["credential", "expiresAt"], message: "Credential must expire after issuance" });
  }
  if (Date.parse(value.credential.expiresAt) - Date.parse(value.credential.issuedAt) > 60 * 60_000) {
    ctx.addIssue({ code: "custom", path: ["credential", "expiresAt"], message: "Credential lifetime is too long" });
  }
  const tokenPrefix = `sk-matrix-funded-${value.credential.tokenId}.`;
  if (!value.credential.token.startsWith(tokenPrefix)) {
    ctx.addIssue({ code: "custom", path: ["credential", "tokenId"], message: "Credential token ID does not match" });
  }
});

export const FundedAiAuthorizationRequestSchema = z.object({
  credential: OpaqueCredentialSchema,
  requestId: canonicalReferenceId(160),
  modelId: ProviderModelReferenceSchema,
  /** Strict hold, or maximum platform liability when billingMode is usage. */
  maxCostMicrousd: MicrousdSchema.min(1),
  billingMode: z.literal("usage").optional(),
  /** Explicit zero-hold customer policy; the provider ceiling remains bounded. */
  billingPolicy: z.literal("postpaid").optional(),
  jevPricingVersion: z.literal(JEV_PRICING_VERSION).optional(),
  /** Gateway-supplied turn identity for interactive priority ordering; never authority. */
  claimKey: FundedAiClaimKeySchema.optional(),
  upstream: FundedAiResolvedUpstreamSchema.optional(),
  upstreamSelection: FundedAiUpstreamSelectionSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.billingPolicy === "postpaid" && value.billingMode !== "usage") {
    ctx.addIssue({ code: "custom", path: ["billingPolicy"], message: "Postpaid policy requires usage billing" });
  }
  if (value.jevPricingVersion !== undefined
    && (value.modelId !== JEV_MODEL_ID || value.billingMode !== "usage")) {
    ctx.addIssue({ code: "custom", path: ["jevPricingVersion"], message: "Jev pricing requires Jev usage authorization" });
  }
  if (value.upstream === "aws_bedrock" && (value.upstreamSelection?.upstream !== "aws_bedrock"
    || !value.upstreamSelection.bedrockRouteFingerprint)) {
    ctx.addIssue({ code: "custom", path: ["upstreamSelection"], message: "Bedrock authorization requires a pinned platform selection" });
  }
  if (value.upstream !== "aws_bedrock" && value.upstreamSelection?.upstream === "aws_bedrock") {
    ctx.addIssue({ code: "custom", path: ["upstream"], message: "Bedrock selection cannot authorize another upstream" });
  }
});

export const FundedAiPolicyCheckRequestSchema = z.object({
  credential: OpaqueCredentialSchema,
  modelId: ProviderModelReferenceSchema,
  /** Opt-in keeps older strict platforms compatible with newer relays. */
  upstreamSelectionVersion: UpstreamSelectionVersionSchema.optional(),
}).strict();

export const FundedAiPolicyCheckResponseSchema = z.object({
  contractVersion: z.literal(1),
  authorized: z.literal(true),
  /** Set for runtimes that pay from a prepaid usage hold (free); absent means postpaid. */
  customerBilling: z.literal("prepaid").optional(),
  identity: FundedAiIdentitySchema.extend({
    tokenId: TokenIdSchema,
    audience: z.literal(FUNDED_AI_AUDIENCE),
    scope: z.literal(FUNDED_AI_SCOPE),
    expiresAt: IsoTimestampSchema,
  }).strict(),
  policy: FundedAiEffectivePolicySchema,
  /** Present only when the request advertised support for this projection. */
  upstreamSelectionVersion: UpstreamSelectionVersionSchema.optional(),
  upstreamSelection: FundedAiUpstreamSelectionSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.upstreamSelection && value.upstreamSelectionVersion === undefined) {
    ctx.addIssue({ code: "custom", path: ["upstreamSelectionVersion"],
      message: "Upstream selection requires negotiated support" });
  }
  if (value.upstreamSelection?.upstream === "aws_bedrock"
    && (value.upstreamSelectionVersion === FUNDED_AI_PINNED_BEDROCK_VERSION) !== Boolean(value.upstreamSelection.bedrockRouteFingerprint)) {
    ctx.addIssue({ code: "custom", path: ["upstreamSelection"], message: "Bedrock fingerprint must match the negotiated version" });
  }
});

export const FundedAiFundingSummarySchema = z.object({
  /** Platform-authoritative capability; local runtime JSON cannot enable purchases. */
  topUpEnabled: z.boolean().optional(),
  asOf: IsoTimestampSchema,
  periodStart: IsoTimestampSchema,
  monthlyBudgetMicrousd: MicrousdSchema,
  settledThisMonthMicrousd: MicrousdSchema,
  reservedMicrousd: MicrousdSchema,
  reservedThisMonthMicrousd: MicrousdSchema,
  promotionalBalanceMicrousd: MicrousdSchema,
  addonBalanceMicrousd: MicrousdSchema,
  creditBalanceMicrousd: MicrousdSchema,
  fundingShortfallMicrousd: MicrousdSchema.optional(),
  remainingBalanceMicrousd: MicrousdSchema,
  remainingBudgetMicrousd: MicrousdSchema,
  previewQuota: PreviewRequestQuotaSchema.optional(),
}).strict().superRefine((value, ctx) => {
  const creditTotal = value.promotionalBalanceMicrousd + value.addonBalanceMicrousd;
  if (!Number.isSafeInteger(creditTotal) || value.creditBalanceMicrousd !== creditTotal) {
    ctx.addIssue({ code: "custom", path: ["creditBalanceMicrousd"], message: "Credit buckets must equal total credit" });
  }
  if (value.remainingBalanceMicrousd !== Math.max(
    0,
    value.creditBalanceMicrousd - value.reservedMicrousd - (value.fundingShortfallMicrousd ?? 0),
  )) {
    ctx.addIssue({ code: "custom", path: ["remainingBalanceMicrousd"], message: "Remaining credit is inconsistent" });
  }
  const expectedBudget = Math.max(
    0,
    value.monthlyBudgetMicrousd - value.settledThisMonthMicrousd - value.reservedThisMonthMicrousd,
  );
  if (value.remainingBudgetMicrousd !== expectedBudget) {
    ctx.addIssue({ code: "custom", path: ["remainingBudgetMicrousd"], message: "Remaining budget is inconsistent" });
  }
  if (value.reservedThisMonthMicrousd > value.reservedMicrousd) {
    ctx.addIssue({ code: "custom", path: ["reservedThisMonthMicrousd"], message: "Monthly reservations cannot exceed all reservations" });
  }
  const period = new Date(value.periodStart);
  const canonicalPeriod = new Date(Date.UTC(period.getUTCFullYear(), period.getUTCMonth(), 1)).toISOString();
  if (value.periodStart !== canonicalPeriod) {
    ctx.addIssue({ code: "custom", path: ["periodStart"], message: "Funding period must start at a UTC month boundary" });
  }
});

/** Shell-safe metering projection for one server-derived runtime identity. */
export const FundedAiRuntimeFundingSummaryResponseSchema = z.object({
  contractVersion: z.literal(1),
  funding: FundedAiFundingSummarySchema,
  policy: FundedAiEffectivePolicySchema,
}).strict().superRefine((value, ctx) => {
  if (value.funding.monthlyBudgetMicrousd !== value.policy.monthlyBudgetMicrousd) {
    ctx.addIssue({ code: "custom", path: ["policy", "monthlyBudgetMicrousd"], message: "Policy and funding budgets must match" });
  }
  if (value.funding.asOf !== value.policy.checkedAt) {
    ctx.addIssue({ code: "custom", path: ["policy", "checkedAt"], message: "Policy and funding timestamps must match" });
  }
});

/** General Chat funding only; speech-only allowances never establish Chat credit. */
export const FundedAiChatAvailabilitySchema = z.object({
  contractVersion: z.literal(1),
  asOf: IsoTimestampSchema,
  eligibleBalanceMicrousd: MicrousdSchema,
  availableBalanceMicrousd: MicrousdSchema,
}).strict().superRefine((value, ctx) => {
  if (value.availableBalanceMicrousd > value.eligibleBalanceMicrousd) {
    ctx.addIssue({ code: "custom", path: ["availableBalanceMicrousd"], message: "Available Chat credit cannot exceed eligible credit" });
  }
});

/** Negotiated separately: the legacy v1 response remains strict and unchanged. */
export const FundedAiRuntimeChatFundingSummaryResponseSchema = FundedAiRuntimeFundingSummaryResponseSchema.safeExtend({
  chatAvailability: FundedAiChatAvailabilitySchema,
  upstreamPreference: FundedAiUpstreamPreferenceViewSchema.optional(),
}).superRefine((value, ctx) => {
  if (value.chatAvailability.asOf !== value.funding.asOf) {
    ctx.addIssue({ code: "custom", path: ["chatAvailability", "asOf"], message: "Chat and funding observations must match" });
  }
  if (value.chatAvailability.eligibleBalanceMicrousd > value.funding.creditBalanceMicrousd
    || value.chatAvailability.availableBalanceMicrousd > value.funding.remainingBalanceMicrousd) {
    ctx.addIssue({ code: "custom", path: ["chatAvailability"], message: "Chat availability must respect aggregate financial protection" });
  }
});
export const FundedAiRuntimeFundingSummaryRequestSchema = z.object({
  includeChatAvailability: z.literal(true).optional(),
  includeUpstreamPreference: z.literal(true).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.includeUpstreamPreference && !value.includeChatAvailability) {
    ctx.addIssue({ code: "custom", path: ["includeChatAvailability"], message: "Preference projection requires the current settings contract" });
  }
});
export type FundedAiChatAvailability = z.infer<typeof FundedAiChatAvailabilitySchema>;

/** Separate from the v1 funding summary so older strict clients keep working. */
export const FundedAiRouteReadinessRequestSchema = z.object({ modelId: z.literal(JEV_MODEL_ID).optional() }).strict();
/** An absent or unknown catalog header requests only the incumbent model set. */
export const FUNDED_AI_READINESS_CATALOG = {
  header: "x-matrix-funded-readiness-catalog-version",
  version: "2",
  maxModels: 11,
  bedrockHeader: "x-matrix-funded-bedrock-catalog-version",
  bedrockVersion: "1",
  bedrockRoutingHeader: "x-matrix-funded-bedrock-routing-receipt",
  bedrockRoutingVersion: "1",
  maxBedrockModels: 8,
} as const;
export const FUNDED_AI_LEGACY_READINESS_MODEL_IDS = [
  ...LEGACY_MANAGED_WORKERS_AI_MODEL_IDS,
  "anthropic/claude-sonnet-5",
] as const;
export const FundedAiRouteReadinessReceiptSchema = z.object({
  contractVersion: z.literal(1),
  globalRevision: RevisionSchema,
  runtimeRevision: RevisionSchema,
  checkedAt: IsoTimestampSchema,
  staleAfter: IsoTimestampSchema,
  readyModelIds: z.array(ProviderModelReferenceSchema)
    .max(FUNDED_AI_READINESS_CATALOG.maxModels + FUNDED_AI_READINESS_CATALOG.maxBedrockModels)
    .refine((models) => new Set(models).size === models.length, "Model IDs must be unique"),
  bedrockReadyModelIds: z.array(ProviderModelReferenceSchema)
    .max(FUNDED_AI_READINESS_CATALOG.maxBedrockModels)
    .refine((models) => new Set(models).size === models.length, "Model IDs must be unique").optional(),
}).strict().superRefine((value, ctx) => {
  if (value.bedrockReadyModelIds?.some(id => !value.readyModelIds.includes(id))) {
    ctx.addIssue({ code: "custom", path: ["bedrockReadyModelIds"], message: "Bedrock routing requires current model readiness" });
  }
  const checked = Date.parse(value.checkedAt);
  const stale = Date.parse(value.staleAfter);
  if (stale <= checked || stale - checked > 30_000) {
    ctx.addIssue({ code: "custom", path: ["staleAfter"], message: "Model readiness freshness is invalid" });
  }
});

export type FundedAiRouteReadinessReceipt = z.infer<typeof FundedAiRouteReadinessReceiptSchema>;
export type FundedAiUpstreamPreferenceValue = z.infer<typeof FundedAiUpstreamPreferenceValueSchema>;
export type FundedAiResolvedUpstream = z.infer<typeof FundedAiResolvedUpstreamSchema>;
export type FundedAiUpstreamSelection = z.infer<typeof FundedAiUpstreamSelectionSchema>;
export type FundedAiUpstreamPreference = z.infer<typeof FundedAiUpstreamPreferenceSchema>;
export type FundedAiUpstreamPreferenceView = z.infer<typeof FundedAiUpstreamPreferenceViewSchema>;

export const FundedAiAuthorizationResponseSchema = z.object({
  contractVersion: z.literal(1),
  authorized: z.literal(true),
  identity: FundedAiIdentitySchema.extend({
    tokenId: TokenIdSchema,
    audience: z.literal(FUNDED_AI_AUDIENCE),
    scope: z.literal(FUNDED_AI_SCOPE),
    expiresAt: IsoTimestampSchema,
  }).strict(),
  policy: FundedAiEffectivePolicySchema,
  funding: FundedAiFundingSummarySchema,
  reservation: z.object({
    reservationId: canonicalReferenceId(160),
    requestId: canonicalReferenceId(160),
    modelId: ProviderModelReferenceSchema,
    reservedMicrousd: MicrousdSchema,
    billingMode: z.literal("usage").optional(),
    billingPolicy: z.literal("postpaid").optional(),
    maxCostMicrousd: MicrousdSchema.min(1).optional(),
    jevPricingVersion: JevProvenanceSchema.shape.pricingVersion.optional(),
    remainingBalanceMicrousd: MicrousdSchema,
    remainingBudgetMicrousd: MicrousdSchema,
    periodStart: IsoTimestampSchema,
    expiresAt: IsoTimestampSchema,
    status: z.literal("reserved"),
    upstream: FundedAiResolvedUpstreamSchema.optional(),
    bedrockRouteFingerprint: FundedBedrockRouteFingerprintSchema.optional(),
  }).strict(),
}).strict().superRefine((value, ctx) => {
  const reservation = value.reservation;
  if (reservation.upstream !== "aws_bedrock" && reservation.bedrockRouteFingerprint !== undefined) {
    ctx.addIssue({ code: "custom", path: ["reservation", "bedrockRouteFingerprint"], message: "Route fingerprint requires Bedrock" });
  }
  if (reservation.billingPolicy === "postpaid") {
    if (reservation.billingMode !== "usage" || reservation.reservedMicrousd !== 0) {
      ctx.addIssue({ code: "custom", path: ["reservation", "billingPolicy"],
        message: "Postpaid usage must not reserve customer credit" });
    }
  } else if (reservation.reservedMicrousd === 0) {
    ctx.addIssue({ code: "custom", path: ["reservation", "reservedMicrousd"],
      message: "Legacy authorization requires a positive hold" });
  }
  if (reservation.billingMode === "usage") {
    if (reservation.maxCostMicrousd === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["reservation", "maxCostMicrousd"],
        message: "Usage reservations require a liability ceiling",
      });
    } else if (reservation.reservedMicrousd > reservation.maxCostMicrousd) {
      ctx.addIssue({
        code: "custom",
        path: ["reservation", "reservedMicrousd"],
        message: "Usage reservation cannot exceed its liability ceiling",
      });
    }
  } else if (reservation.maxCostMicrousd !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["reservation", "maxCostMicrousd"],
      message: "Strict reservations do not expose a separate liability ceiling",
    });
  }
  if (reservation.jevPricingVersion !== undefined
    && (reservation.modelId !== JEV_MODEL_ID || reservation.billingMode !== "usage")) {
    ctx.addIssue({ code: "custom", path: ["reservation", "jevPricingVersion"],
      message: "Jev pricing requires Jev usage authorization" });
  }
});

export const FundedAiSettlementRequestSchema = z.object({
  reservationId: canonicalReferenceId(160),
  tokenId: TokenIdSchema,
  actualCostMicrousd: MicrousdSchema,
}).strict();

export const FundedAiFinalizationRequestSchema = z.discriminatedUnion("mode", [
  z.object({
    reservationId: canonicalReferenceId(160),
    tokenId: TokenIdSchema,
    mode: z.literal("exact"),
    actualCostMicrousd: MicrousdSchema,
    jevProvenance: JevProvenanceSchema.optional(),
    /** Control-authenticated Relay failure; valid only for captured postpaid usage. */
    customerCharge: z.literal("waived").optional(),
    upstreamProvenance: FundedAiUpstreamProvenanceSchema.optional(),
  }).strict().refine((value) => !(value.jevProvenance && value.upstreamProvenance), {
    message: "Jev and generic upstream provenance are mutually exclusive",
  }),
  z.object({
    reservationId: canonicalReferenceId(160),
    tokenId: TokenIdSchema,
    mode: z.literal("conservative"),
  }).strict(),
  // Trusted relay attestation only: no upstream call occurred after start.
  // There is no caller-supplied amount or invented provider provenance.
  z.object({
    reservationId: canonicalReferenceId(160),
    tokenId: TokenIdSchema,
    mode: z.literal("not_dispatched"),
    expectedRequestId: canonicalReferenceId(160),
    jevPricingVersion: JevProvenanceSchema.shape.pricingVersion,
  }).strict(),
]);

export const FundedAiStartRequestSchema = z.object({
  reservationId: canonicalReferenceId(160),
  tokenId: TokenIdSchema,
  /** New Relay attempts are immutable; legacy callers retain the v1 shape. */
  executionId: canonicalReferenceId(160).optional(),
}).strict();

export const FundedAiStartResponseSchema = z.object({
  contractVersion: z.literal(1),
  reservationId: canonicalReferenceId(160),
  requestId: canonicalReferenceId(160),
  tokenId: TokenIdSchema,
  startedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
  status: z.literal("in_flight"),
  executionId: canonicalReferenceId(160).optional(),
}).strict();

export const FundedAiSettlementResponseSchema = z.object({
  contractVersion: z.literal(1),
  reservationId: canonicalReferenceId(160),
  requestId: canonicalReferenceId(160),
  tokenId: TokenIdSchema,
  actualCostMicrousd: MicrousdSchema,
  /** Usage mode audits provider cost separately from the user's capped debit. */
  chargedCostMicrousd: MicrousdSchema.optional(),
  matrixAbsorbedMicrousd: MicrousdSchema.optional(),
  releasedMicrousd: MicrousdSchema,
  remainingBalanceMicrousd: MicrousdSchema,
  remainingBudgetMicrousd: MicrousdSchema,
  funding: FundedAiFundingSummarySchema,
  settledAt: IsoTimestampSchema,
  status: z.literal("settled"),
}).strict().superRefine((value, ctx) => {
  const hasCharged = value.chargedCostMicrousd !== undefined;
  const hasAbsorbed = value.matrixAbsorbedMicrousd !== undefined;
  if (hasCharged !== hasAbsorbed) {
    ctx.addIssue({
      code: "custom",
      path: hasCharged ? ["matrixAbsorbedMicrousd"] : ["chargedCostMicrousd"],
      message: "Usage settlement attribution must include both amounts",
    });
    return;
  }
  if (hasCharged && hasAbsorbed) {
    const attributed = value.chargedCostMicrousd! + value.matrixAbsorbedMicrousd!;
    if (!Number.isSafeInteger(attributed) || attributed !== value.actualCostMicrousd) {
      ctx.addIssue({
        code: "custom",
        path: ["actualCostMicrousd"],
        message: "Usage settlement attribution must equal provider cost",
      });
    }
  }
});

export const FundedAiFinalizationResponseSchema = FundedAiSettlementResponseSchema.extend({
  finalizationMode: z.enum(["exact", "conservative"]),
}).strict();

export const FundedAiReleaseRequestSchema = z.object({
  reservationId: canonicalReferenceId(160),
  tokenId: TokenIdSchema,
  reason: z.literal("pre_upstream_failure"),
}).strict();

export const FundedAiReleaseResponseSchema = z.object({
  contractVersion: z.literal(1),
  reservationId: canonicalReferenceId(160),
  requestId: canonicalReferenceId(160),
  tokenId: TokenIdSchema,
  releasedMicrousd: MicrousdSchema,
  releasedAt: IsoTimestampSchema,
  reason: z.literal("pre_upstream_failure"),
  status: z.literal("released"),
  funding: FundedAiFundingSummarySchema,
}).strict();

/** Why an owner's funded slot refused a request; the gateway uses it only for waiting state. */
export const FundedAiPriorityReasonSchema = z.enum(["slot_busy", "priority_hold", "priority_queue", "priority_full"]);

const SafeErrorSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("unauthorized"), message: z.literal("Unauthorized") }).strict(),
  z.object({ code: z.literal("access_disabled"), message: z.literal("Matrix-funded AI is unavailable") }).strict(),
  z.object({ code: z.literal("model_not_allowed"), message: z.literal("This model is not available") }).strict(),
  z.object({
    code: z.literal("rate_limited"),
    message: z.literal("Try again later"),
    reason: FundedAiPriorityReasonSchema.optional(),
  }).strict(),
  z.object({
    code: z.literal("busy"),
    message: z.literal("Matrix AI is busy; try again later"),
    retryAt: IsoTimestampSchema,
  }).strict(),
  z.object({ code: z.literal("revision_conflict"), message: z.literal("Policy changed; refresh and try again") }).strict(),
  z.object({ code: z.literal("insufficient_credit"), message: z.literal("Not enough Matrix AI credit") }).strict(),
  z.object({ code: z.literal("budget_exceeded"), message: z.literal("Monthly AI budget reached") }).strict(),
  z.object({ code: z.literal("idempotency_conflict"), message: z.literal("Request already used") }).strict(),
  z.object({ code: z.literal("reservation_expired"), message: z.literal("AI usage reservation expired") }).strict(),
  z.object({ code: z.literal("over_settlement"), message: z.literal("AI usage exceeds its reservation") }).strict(),
  z.object({ code: z.literal("reservation_closed"), message: z.literal("AI usage reservation is already closed") }).strict(),
  z.object({ code: z.literal("invalid_request"), message: z.literal("Invalid request") }).strict(),
  z.object({ code: z.literal("not_found"), message: z.literal("Runtime not found") }).strict(),
  z.object({ code: z.literal("unavailable"), message: z.literal("Service unavailable") }).strict(),
]);

export const FundedAiSafeErrorSchema = z.object({ error: SafeErrorSchema }).strict();

export type FundedAiIdentity = z.infer<typeof FundedAiIdentitySchema>;
export type FundedAiGlobalPolicy = z.infer<typeof FundedAiGlobalPolicySchema>;
export type FundedAiOperatorGlobalPolicyUpdateRequest = z.infer<typeof FundedAiOperatorGlobalPolicyUpdateRequestSchema>;
export type FundedAiOperatorGlobalPolicyResponse = z.infer<typeof FundedAiOperatorGlobalPolicyResponseSchema>;
export type FundedAiOperatorRuntimePolicyUpdateRequest = z.infer<typeof FundedAiOperatorRuntimePolicyUpdateRequestSchema>;
export type FundedAiOperatorRuntimePolicyResponse = z.infer<typeof FundedAiOperatorRuntimePolicyResponseSchema>;
export type FundedAiPromotionalGrantResponse = z.infer<typeof FundedAiPromotionalGrantResponseSchema>;
export type FundedAiEffectivePolicy = z.infer<typeof FundedAiEffectivePolicySchema>;
export type FundedAiRuntimeCredentialIssueResponse = z.infer<typeof FundedAiRuntimeCredentialIssueResponseSchema>;
export type FundedAiRequestClass = z.infer<typeof FundedAiRequestClassSchema>;
export type FundedAiRuntimeCredentialIssueRequest = z.infer<typeof FundedAiRuntimeCredentialIssueRequestSchema>;
export type FundedAiPriorityReason = z.infer<typeof FundedAiPriorityReasonSchema>;
export type FundedAiAuthorizationRequest = z.infer<typeof FundedAiAuthorizationRequestSchema>;
export type FundedAiAuthorizationResponse = z.infer<typeof FundedAiAuthorizationResponseSchema>;
export type FundedAiPolicyCheckRequest = z.infer<typeof FundedAiPolicyCheckRequestSchema>;
export type FundedAiPolicyCheckResponse = z.infer<typeof FundedAiPolicyCheckResponseSchema>;
export type FundedAiSettlementRequest = z.infer<typeof FundedAiSettlementRequestSchema>;
export type FundedAiSettlementResponse = z.infer<typeof FundedAiSettlementResponseSchema>;
export type FundedAiFinalizationRequest = z.infer<typeof FundedAiFinalizationRequestSchema>;
export type FundedAiFinalizationResponse = z.infer<typeof FundedAiFinalizationResponseSchema>;
export type FundedAiStartRequest = z.infer<typeof FundedAiStartRequestSchema>;
export type FundedAiStartResponse = z.infer<typeof FundedAiStartResponseSchema>;
export type FundedAiReleaseRequest = z.infer<typeof FundedAiReleaseRequestSchema>;
export type FundedAiReleaseResponse = z.infer<typeof FundedAiReleaseResponseSchema>;
export type FundedAiFundingSummary = z.infer<typeof FundedAiFundingSummarySchema>;
export type FundedAiRuntimeFundingSummaryResponse = z.infer<typeof FundedAiRuntimeFundingSummaryResponseSchema>;
export type FundedAiSafeError = z.infer<typeof FundedAiSafeErrorSchema>;
