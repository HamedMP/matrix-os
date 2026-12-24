import { MatrixOpenAiConnectionSchema } from "#matrix-openai-connection";
import { z } from "zod/v4";
import { canonicalReferenceId, canonicalSafeLabel } from "#canonical-chat-primitives";
import { IsoTimestampSchema, ProviderModelReferenceSchema } from "#contract-primitives";
import {
  MatrixAnthropicConnectionSchema,
  MatrixAnthropicCredentialGenerationSchema,
} from "#matrix-anthropic-connection";
import { FundedAiUpstreamPreferenceViewSchema } from "#funded-ai";

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

const AiProviderIdSchema = canonicalReferenceId(128);
const AiPolicyVersionSchema = canonicalReferenceId(160);
const NullableTimestampSchema = IsoTimestampSchema.nullable();

export const AiProviderVendorSchema = z.enum([
  "anthropic",
  "openrouter",
  "openai",
  "baseten",
  "cloudflare",
  "google",
  "moonshotai",
  "alibaba",
  "amazon",
]);

export const AiProviderReadinessStateSchema = z.enum([
  "ready",
  "setup_required",
  "auth_required",
  "invalid",
  "expired",
  "unavailable",
  "disabled",
  "stale",
  "unknown",
]);

export const AiProviderActionSchema = z.enum([
  "none",
  "connect",
  "enter_api_key",
  "open_terminal",
  "retry",
  "contact_owner",
]);

export const AiProviderSafeReasonSchema = z.enum([
  "auth",
  "timeout",
  "rate_limited",
  "provider_unavailable",
  "policy",
  "credit_required",
  "credit_reserved",
  "budget_exceeded",
  "unknown",
]);

export const AiProviderSafeReasonLabels: Readonly<Record<z.infer<typeof AiProviderSafeReasonSchema>, string>> = {
  auth: "Authentication required", timeout: "Connection timed out", rate_limited: "Temporarily limited",
  provider_unavailable: "Unavailable", policy: "Unavailable under current policy", credit_required: "Credit required",
  credit_reserved: "Credit reserved", budget_exceeded: "Monthly AI budget reached", unknown: "Unavailable",
};

export function aiProviderSafeReasonLabel(reason: z.infer<typeof AiProviderSafeReasonSchema> | null): string {
  return reason === null ? "Unavailable" : AiProviderSafeReasonLabels[reason];
}

export const AiProviderReadinessSchema = z.object({
  state: AiProviderReadinessStateSchema,
  checkedAt: NullableTimestampSchema,
  staleAfter: NullableTimestampSchema,
  action: AiProviderActionSchema,
  safeReason: AiProviderSafeReasonSchema.nullable(),
}).strict().superRefine((readiness, ctx) => {
  if (readiness.state === "ready" && readiness.action !== "none") {
    ctx.addIssue({ code: "custom", path: ["action"], message: "Ready providers cannot require setup" });
  }
  if (readiness.state !== "ready" && readiness.action === "none") {
    ctx.addIssue({ code: "custom", path: ["action"], message: "Unavailable providers require an action" });
  }
  if (readiness.checkedAt === null && readiness.staleAfter !== null) {
    ctx.addIssue({ code: "custom", path: ["staleAfter"], message: "Staleness requires a checked time" });
  }
});

/** Evidence of local CLI configuration only. It never establishes remote access. */
export const AiProviderLocalObservationSchema = z.object({
  state: z.enum(["present_unverified", "absent", "unknown"]),
  checkedAt: NullableTimestampSchema,
  staleAfter: NullableTimestampSchema,
}).strict();

/** A selected native CLI route observed locally; never remote or funded readiness. */
export const AiProviderNativeRouteObservationSchema = z.object({
  providerId: AiProviderIdSchema,
  modelId: ProviderModelReferenceSchema,
  credentialKind: z.enum(["provider_profile", "api_key", "custom"]),
  localObservation: AiProviderLocalObservationSchema,
}).strict();

export const AiAccessSourceViewSchema = AiProviderReadinessSchema.extend({
  id: AiProviderIdSchema,
  displayName: canonicalSafeLabel(120, 480),
  fundingKind: z.enum(["matrix_included", "owner_account", "owner_api_key", "matrix_addon"]),
  vendor: AiProviderVendorSchema,
  accountLabel: canonicalSafeLabel(120, 480).nullable(),
  eligibleModelIds: z.array(ProviderModelReferenceSchema).max(64),
  /** Fresh policy inventory for internal catalog projection; never execution authority. */
  discoverableModelIds: z.array(ProviderModelReferenceSchema).max(64).optional(),
  /** Opaque owner-key incarnation used to fence work accepted before key replacement. */
  credentialGeneration: MatrixAnthropicCredentialGenerationSchema.optional(),
  policyVersion: AiPolicyVersionSchema,
  localObservation: AiProviderLocalObservationSchema.optional(),
}).strict().superRefine((source, ctx) => {
  if (!unique(source.eligibleModelIds)) {
    ctx.addIssue({ code: "custom", path: ["eligibleModelIds"], message: "Duplicate eligible model" });
  }
  if (source.discoverableModelIds && !unique(source.discoverableModelIds)) {
    ctx.addIssue({ code: "custom", path: ["discoverableModelIds"], message: "Duplicate discoverable model" });
  }
  if (source.fundingKind === "matrix_included" && source.accountLabel === null) {
    ctx.addIssue({ code: "custom", path: ["accountLabel"], message: "Included access requires a label" });
  }
});

export const AiProviderAccountViewSchema = AiProviderReadinessSchema.extend({
  id: AiProviderIdSchema,
  vendor: AiProviderVendorSchema,
  authMethod: z.enum(["provider_profile", "api_key", "oauth_pkce"]).nullable(),
  accountLabel: canonicalSafeLabel(120, 480).nullable(),
}).strict().superRefine((account, ctx) => {
  if (account.state === "setup_required" && account.authMethod !== null) {
    ctx.addIssue({ code: "custom", path: ["authMethod"], message: "Unconfigured accounts cannot claim authentication" });
  }
  if (account.state === "ready" && account.authMethod === null) {
    ctx.addIssue({ code: "custom", path: ["authMethod"], message: "Ready accounts require an authentication method" });
  }
});

export const AiProviderDriverCapabilitySchema = z.enum([
  "tools",
  "resume",
  "subagents",
  "vision",
  "audio",
  "reasoning",
  "cancellation",
  "project_context",
]);

export const AiProviderDriverViewSchema = z.object({
  id: AiProviderIdSchema,
  displayName: canonicalSafeLabel(120, 480),
  kind: z.enum(["agent_sdk", "cli", "acp", "openai_compatible"]),
  installState: z.enum(["installed", "missing", "installing", "failed", "unknown"]),
  health: z.enum(["ready", "degraded", "stopped", "unavailable", "unknown"]),
  nativeRouteObservation: AiProviderNativeRouteObservationSchema.optional(),
  capabilities: z.array(AiProviderDriverCapabilitySchema).max(16),
  setupActions: z.array(z.enum([
    "install",
    "connect_account",
    "enter_api_key",
    "open_terminal",
    "retry",
  ])).max(8),
}).strict().superRefine((driver, ctx) => {
  if (!unique(driver.capabilities)) {
    ctx.addIssue({ code: "custom", path: ["capabilities"], message: "Duplicate driver capability" });
  }
  if (!unique(driver.setupActions)) {
    ctx.addIssue({ code: "custom", path: ["setupActions"], message: "Duplicate setup action" });
  }
});

export const AiModelDescriptorViewSchema = z.object({
  id: ProviderModelReferenceSchema,
  vendor: AiProviderVendorSchema,
  displayName: canonicalSafeLabel(120, 480),
  status: z.enum(["current", "legacy", "preview", "retired", "unavailable"]),
  capabilities: z.array(z.enum([
    "tools",
    "vision",
    "audio",
    "reasoning",
    "long_context",
  ])).max(16),
  effortControls: z.array(z.enum(["low", "medium", "high", "xhigh", "max"])).max(5),
  eligibleAccessSourceIds: z.array(AiProviderIdSchema).max(16),
  dataPolicies: z.array(z.object({
    accessSourceId: AiProviderIdSchema,
    route: z.enum(["matrix_relay", "owner_direct", "provider_router"]),
    disclosureKey: canonicalReferenceId(120),
  }).strict()).max(16),
  aliases: z.array(ProviderModelReferenceSchema).max(16),
  catalogVersion: AiPolicyVersionSchema,
}).strict().superRefine((model, ctx) => {
  for (const key of ["capabilities", "effortControls", "eligibleAccessSourceIds", "aliases"] as const) {
    if (!unique(model[key])) {
      ctx.addIssue({ code: "custom", path: [key], message: `Duplicate ${key} value` });
    }
  }
  if (model.aliases.includes(model.id)) {
    ctx.addIssue({ code: "custom", path: ["aliases"], message: "A model cannot alias itself" });
  }
  const policySourceIds = model.dataPolicies.map((policy) => policy.accessSourceId);
  if (!unique(policySourceIds)) {
    ctx.addIssue({ code: "custom", path: ["dataPolicies"], message: "Duplicate access source policy" });
  }
  if (policySourceIds.length !== model.eligibleAccessSourceIds.length
    || policySourceIds.some((sourceId) => !model.eligibleAccessSourceIds.includes(sourceId))) {
    ctx.addIssue({
      code: "custom",
      path: ["dataPolicies"],
      message: "Every eligible access source requires one data policy",
    });
  }
});

export const AiProviderInstanceViewSchema = z.object({
  id: AiProviderIdSchema,
  driverId: AiProviderIdSchema,
  vendor: AiProviderVendorSchema,
  accountId: AiProviderIdSchema.nullable(),
  accessSourceId: AiProviderIdSchema,
  label: canonicalSafeLabel(160, 640),
  readiness: AiProviderReadinessSchema,
  capabilitySnapshot: z.array(AiProviderDriverCapabilitySchema).max(16),
  modelIds: z.array(ProviderModelReferenceSchema).max(64),
  defaultModelId: ProviderModelReferenceSchema.nullable(),
  catalogVersion: AiPolicyVersionSchema,
}).strict().superRefine((instance, ctx) => {
  if (!unique(instance.capabilitySnapshot)) {
    ctx.addIssue({ code: "custom", path: ["capabilitySnapshot"], message: "Duplicate instance capability" });
  }
  if (!unique(instance.modelIds)) {
    ctx.addIssue({ code: "custom", path: ["modelIds"], message: "Duplicate instance model" });
  }
  if (instance.defaultModelId !== null && !instance.modelIds.includes(instance.defaultModelId)) {
    ctx.addIssue({ code: "custom", path: ["defaultModelId"], message: "Default model is not available on the instance" });
  }
  if (instance.readiness.state !== "ready" && instance.defaultModelId !== null) {
    ctx.addIssue({ code: "custom", path: ["defaultModelId"], message: "Unavailable instances cannot have a default model" });
  }
});

/** Native CLI catalogs support arbitrary provider IDs without inventing funded accounts. */
const AiNativeHarnessKindSchema = z.enum(["pi", "opencode", "hermes", "openclaw", "antigravity"]);
export const AiNativeHarnessCatalogSchema = z.object({
  profiles: z.array(z.object({
    harness: AiNativeHarnessKindSchema,
    providerId: canonicalReferenceId(96),
    providerDisplayName: canonicalSafeLabel(120, 480),
    models: z.array(z.object({ id: ProviderModelReferenceSchema, displayName: canonicalSafeLabel(120, 480), enabled: z.boolean() }).strict()).max(256),
    defaultModelId: ProviderModelReferenceSchema.nullable(),
    localObservation: AiProviderLocalObservationSchema,
    /** Antigravity only: the bounded `agy models` probe verdict, never token bytes. */
    readiness: AiProviderReadinessSchema.optional(),
  }).strict()).max(48),
  failures: z.array(AiNativeHarnessKindSchema).max(5),
}).strict().superRefine((catalog, ctx) => {
  if (!unique(catalog.profiles.map((profile) => `${profile.harness}:${profile.providerId}`)) || !unique(catalog.failures))
    ctx.addIssue({ code: "custom", message: "Duplicate native catalog scope" });
  catalog.profiles.forEach((profile, index) => {
    const antigravity = profile.harness === "antigravity";
    if (antigravity !== (profile.readiness !== undefined) || (antigravity && (profile.providerId !== "antigravity"
      || (profile.readiness?.state === "ready") !== (profile.models.length > 0 && profile.defaultModelId !== null))))
      ctx.addIssue({ code: "custom", path: ["profiles", index], message: "Invalid Antigravity probe profile" });
  });
  for (const harness of AiNativeHarnessKindSchema.options) if (catalog.profiles.filter((profile) => profile.harness === harness && profile.defaultModelId !== null).length > 1)
    ctx.addIssue({ code: "custom", message: "Ambiguous native default" });
  catalog.profiles.forEach((profile, index) => {
    if (profile.harness === "hermes" && !["openai-codex", "openai-api", "anthropic", "openrouter"].includes(profile.providerId))
      ctx.addIssue({ code: "custom", path: ["profiles", index], message: "Unsupported Hermes native provider" });
    if (!profile.models.every((model) => model.id.startsWith(`${profile.providerId}:`)) || !unique(profile.models.map((model) => model.id)) || (profile.defaultModelId !== null && !profile.models.some((model) => model.id === profile.defaultModelId && model.enabled)))
      ctx.addIssue({ code: "custom", path: ["profiles", index], message: "Invalid native default or model inventory" });
  });
});

export const AiProviderSnapshotV3Schema = z.object({
  contractVersion: z.literal(3),
  nativeHarnessCatalog: AiNativeHarnessCatalogSchema.optional(),
  matrixOpenAiConnection: MatrixOpenAiConnectionSchema.optional(),
  matrixAnthropicConnection: MatrixAnthropicConnectionSchema.optional(),
  upstreamPreference: FundedAiUpstreamPreferenceViewSchema.optional(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  refreshedAt: IsoTimestampSchema,
  accessSources: z.array(AiAccessSourceViewSchema).max(16),
  accounts: z.array(AiProviderAccountViewSchema).max(16),
  drivers: z.array(AiProviderDriverViewSchema).max(20),
  instances: z.array(AiProviderInstanceViewSchema).max(64),
  models: z.array(AiModelDescriptorViewSchema).max(128),
  active: z.object({
    providerInstanceId: AiProviderIdSchema.nullable(),
    accessSourceId: AiProviderIdSchema.nullable(),
    modelId: ProviderModelReferenceSchema.nullable(),
  }).strict(),
}).strict().superRefine((snapshot, ctx) => {
  const collections = [
    ["accessSources", snapshot.accessSources.map((value) => value.id)],
    ["accounts", snapshot.accounts.map((value) => value.id)],
    ["drivers", snapshot.drivers.map((value) => value.id)],
    ["instances", snapshot.instances.map((value) => value.id)],
    ["models", snapshot.models.map((value) => value.id)],
  ] as const;
  for (const [key, ids] of collections) {
    if (!unique(ids)) {
      ctx.addIssue({ code: "custom", path: [key], message: `Duplicate ${key} id` });
    }
  }

  const sources = new Map(snapshot.accessSources.map((value) => [value.id, value]));
  const accounts = new Map(snapshot.accounts.map((value) => [value.id, value]));
  const drivers = new Map(snapshot.drivers.map((value) => [value.id, value]));
  const models = new Map(snapshot.models.map((value) => [value.id, value]));
  const instances = new Map(snapshot.instances.map((value) => [value.id, value]));

  snapshot.models.forEach((model, index) => {
    model.eligibleAccessSourceIds.forEach((sourceId, sourceIndex) => {
      if (!sources.has(sourceId)) {
        ctx.addIssue({ code: "custom", path: ["models", index, "eligibleAccessSourceIds", sourceIndex], message: "Unknown access source" });
      }
    });
    model.dataPolicies.forEach((policy, policyIndex) => {
      if (!sources.has(policy.accessSourceId)) {
        ctx.addIssue({ code: "custom", path: ["models", index, "dataPolicies", policyIndex, "accessSourceId"], message: "Unknown access source" });
      }
    });
  });

  snapshot.instances.forEach((instance, index) => {
    const source = sources.get(instance.accessSourceId);
    if (!drivers.has(instance.driverId)) {
      ctx.addIssue({ code: "custom", path: ["instances", index, "driverId"], message: "Unknown provider driver" });
    }
    if (source === undefined || source.vendor !== instance.vendor) {
      ctx.addIssue({ code: "custom", path: ["instances", index, "accessSourceId"], message: "Unknown or incompatible access source" });
    }
    if (instance.accountId !== null) {
      const account = accounts.get(instance.accountId);
      if (account === undefined || account.vendor !== instance.vendor) {
        ctx.addIssue({ code: "custom", path: ["instances", index, "accountId"], message: "Unknown or incompatible provider account" });
      }
    }
    instance.modelIds.forEach((modelId, modelIndex) => {
      const model = models.get(modelId);
      if (model === undefined
        || model.vendor !== instance.vendor
        || !source?.eligibleModelIds.includes(modelId)
        || !model.eligibleAccessSourceIds.includes(instance.accessSourceId)) {
        ctx.addIssue({ code: "custom", path: ["instances", index, "modelIds", modelIndex], message: "Model is not eligible for this instance" });
      }
    });
  });

  const activeValues = Object.values(snapshot.active);
  const hasActive = activeValues.some((value) => value !== null);
  if (hasActive && activeValues.some((value) => value === null)) {
    ctx.addIssue({ code: "custom", path: ["active"], message: "Active selection must be complete" });
    return;
  }
  if (!hasActive) return;
  const instance = instances.get(snapshot.active.providerInstanceId!);
  if (instance === undefined
    || instance.readiness.state !== "ready"
    || instance.accessSourceId !== snapshot.active.accessSourceId
    || !instance.modelIds.includes(snapshot.active.modelId!)) {
    ctx.addIssue({ code: "custom", path: ["active"], message: "Active selection is not runnable" });
  }
});

export type AiProviderVendor = z.infer<typeof AiProviderVendorSchema>;
export type AiProviderReadinessState = z.infer<typeof AiProviderReadinessStateSchema>;
export type AiProviderReadiness = z.infer<typeof AiProviderReadinessSchema>;
export type AiProviderLocalObservation = z.infer<typeof AiProviderLocalObservationSchema>;
export type AiAccessSourceView = z.infer<typeof AiAccessSourceViewSchema>;
export type AiProviderAccountView = z.infer<typeof AiProviderAccountViewSchema>;
export type AiProviderDriverCapability = z.infer<typeof AiProviderDriverCapabilitySchema>;
export type AiProviderDriverView = z.infer<typeof AiProviderDriverViewSchema>;
export type AiProviderInstanceView = z.infer<typeof AiProviderInstanceViewSchema>;
export type AiModelDescriptorView = z.infer<typeof AiModelDescriptorViewSchema>;
export type AiProviderSnapshotV3 = z.infer<typeof AiProviderSnapshotV3Schema>;

export const MATRIX_BEDROCK_SOURCE_ID = "matrix_bedrock";
export const MATRIX_BEDROCK_DISCLOSURE_KEY = "matrix-aws-bedrock";

/** Platform routing for an exact Matrix model on the OpenAI-compatible Bedrock relay. */
export function isEffectiveBedrockModel(
  snapshot: (Pick<AiProviderSnapshotV3, "upstreamPreference"> & {
    accessSources?: readonly Pick<AiAccessSourceView, "id" | "eligibleModelIds">[];
    models?: readonly Pick<AiModelDescriptorView, "id" | "dataPolicies">[];
  }) | undefined,
  accessSourceId: string,
  modelId: string,
): boolean {
  if (accessSourceId !== "matrix_included" && accessSourceId !== MATRIX_BEDROCK_SOURCE_ID) return false;
  const leafModelId = modelId.replace(/^anthropic\//, "");
  if (accessSourceId === MATRIX_BEDROCK_SOURCE_ID && snapshot?.accessSources?.some(source =>
    source.id === MATRIX_BEDROCK_SOURCE_ID && source.eligibleModelIds.includes(leafModelId))) return true;
  if (snapshot?.models?.find(model => model.id === leafModelId)?.dataPolicies?.some(policy =>
    policy.accessSourceId === accessSourceId && policy.route === "matrix_relay"
      && policy.disclosureKey === MATRIX_BEDROCK_DISCLOSURE_KEY)) return true;
  if (snapshot?.upstreamPreference?.effectiveUpstream !== "aws_bedrock") return false;
  return (snapshot.upstreamPreference.effectiveBedrockModelIds ?? [])
    .some((candidate) => candidate.replace(/^anthropic\//, "") === leafModelId);
}
