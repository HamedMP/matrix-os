import { createFundedCredentialIssuer } from './ai-funded-credential-issuer.js';
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  FUNDED_AI_AUDIENCE,
  FUNDED_AI_SCOPE,
  FundedAiGlobalPolicySchema,
  FundedAiOperatorGlobalPolicyUpdateRequestSchema,
  IsoTimestampSchema,
  isManagedWorkersAiModel,
  type FundedAiGlobalPolicy,
  type FundedAiIdentity,
  type FundedAiRequestClass,
  type FundedAiUpstreamSelection,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { sql } from "kysely";
import type { PlatformDB } from "./db.js";
import { AiFundedPolicyError } from "./ai-funded-policy-errors.js";
import { createAiFundedMeteringRepository } from "./ai-funded-metering-repository.js";
import { createFundedTerminalOutcome } from "./ai-funded-terminal-outcome.js";
import { createFundedExecutionBatch } from "./ai-funded-execution-batch.js";
import { createFundedExecutionRecovery } from "./ai-funded-execution-recovery.js";
import { isBoundedPreviewProvisioningClass } from "./preview-runtime-access.js";
import { alignCustomerOrdinaryModels } from "./customer-ordinary-model-policy.js";
import type { FreeFundingConfig } from "./free-tier/funded-policy.js";

export { AiFundedPolicyError, type AiFundedPolicyErrorCode } from "./ai-funded-policy-errors.js";

const ModelIdsSchema = z.array(z.string().min(3).max(200).refine(value =>
  /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value) || isManagedWorkersAiModel(value)))
  .max(64).refine((values) => new Set(values).size === values.length);
const IdentitySchema = z.object({
  ownerId: z.string().min(1).max(160),
  machineId: z.string().min(1).max(160),
  runtimeSlot: z.string().min(1).max(80),
}).strict();
const GlobalPolicyUpdateSchema = FundedAiOperatorGlobalPolicyUpdateRequestSchema.extend({
  allowedModelIds: ModelIdsSchema,
});
const RuntimePolicyUpdateSchema = z.object({
  identity: IdentitySchema,
  expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
  enabled: z.boolean(),
  allowedModelIds: ModelIdsSchema,
  monthlyBudgetMicrousd: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  expiresAt: IsoTimestampSchema.nullable(),
}).strict();

export interface AiFundedPolicyRepositoryOptions {
  db: PlatformDB;
  credentialHashSecret: string;
  now?: () => Date;
  tokenIdFactory?: () => string;
  tokenSecretFactory?: () => string;
  credentialTtlMs?: number;
  issueCooldownMs?: number;
  policyFreshnessMs?: number;
  reservationTtlMs?: number;
  inFlightTtlMs?: number;
  reservationIdFactory?: () => string;
  /** Free metal runtimes' funded admission settings (ENG-520 P7); unset refuses free funded work. */
  freeFunding?: FreeFundingConfig;
  /** Reports a free runtime refused for its daily or monthly allowance (ENG-520 telemetry). */
  onFreeAllowanceRefused?: (input: { ownerId: string; code: "insufficient_credit" | "budget_exceeded"; at: Date }) => void;
  verifyUpstream?: (input: { ownerId: string; modelId: string; selection: FundedAiUpstreamSelection }) => Promise<boolean>;
}

export type SetRuntimePolicyInput = z.infer<typeof RuntimePolicyUpdateSchema>;

function parseModels(value: string): string[] {
  try {
    return ModelIdsSchema.parse(JSON.parse(value));
  } catch (error: unknown) {
    const category = error instanceof SyntaxError
      ? "syntax_error"
      : error instanceof z.ZodError
        ? "schema_error"
        : "unexpected_error";
    console.error(`[ai-funded-policy] invalid stored model configuration (${category})`);
    throw new Error("Invalid funded AI policy model configuration", { cause: error });
  }
}

function intersectModels(globalModels: string[], runtimeModels: string[]): string[] {
  const runtimeSet = new Set(runtimeModels);
  return globalModels.filter((model) => runtimeSet.has(model));
}

function utcMonthStart(at: Date): string {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString();
}

export function createAiFundedPolicyRepository(options: AiFundedPolicyRepositoryOptions) {
  if (options.credentialHashSecret.length < 32) {
    throw new Error("Funded AI credential hash secret must be at least 32 characters");
  }
  const now = options.now ?? (() => new Date());
  const tokenIdFactory = options.tokenIdFactory ?? randomUUID;
  const tokenSecretFactory = options.tokenSecretFactory ?? (() => randomBytes(32).toString("base64url"));
  const credentialTtlMs = options.credentialTtlMs ?? 15 * 60_000;
  const issueCooldownMs = options.issueCooldownMs ?? 30_000;
  const policyFreshnessMs = options.policyFreshnessMs ?? 60_000;
  const reservationTtlMs = options.reservationTtlMs ?? 5 * 60_000;
  const inFlightTtlMs = options.inFlightTtlMs ?? 30 * 60_000;
  if (credentialTtlMs < 60_000 || credentialTtlMs > 60 * 60_000) throw new Error("Invalid credential TTL");
  if (issueCooldownMs < 1_000 || issueCooldownMs > credentialTtlMs) throw new Error("Invalid issue cooldown");
  if (policyFreshnessMs < 1_000 || policyFreshnessMs > 5 * 60_000) throw new Error("Invalid policy freshness");
  if (reservationTtlMs < 30_000 || reservationTtlMs > 15 * 60_000) throw new Error("Invalid reservation TTL");
  if (inFlightTtlMs < 60_000 || inFlightTtlMs > 60 * 60_000) throw new Error("Invalid in-flight TTL");

  const hashCredential = (credential: string) => createHmac("sha256", options.credentialHashSecret)
    .update(credential).digest("hex");

  async function getGlobalPolicy(): Promise<FundedAiGlobalPolicy> {
    await options.db.ready;
    const row = await options.db.executor.selectFrom("ai_funded_global_policy")
      .selectAll().where("policy_id", "=", "default").executeTakeFirstOrThrow();
    return FundedAiGlobalPolicySchema.parse({
      enabled: row.enabled,
      defaultUpstream: row.default_upstream,
      revision: row.revision,
      allowedModelIds: parseModels(row.allowed_model_ids),
      updatedAt: row.updated_at,
    });
  }

  async function getRuntimePolicy(identityInput: FundedAiIdentity) {
    const identity = IdentitySchema.parse(identityInput);
    await options.db.ready;
    const row = await options.db.executor.selectFrom("ai_funded_runtime_policies as runtime")
      .innerJoin("user_machines as machine", "machine.machine_id", "runtime.machine_id")
      .select([
        "runtime.enabled",
        "runtime.revision",
        "runtime.allowed_model_ids",
        "runtime.monthly_budget_microusd",
        "runtime.expires_at",
        "runtime.updated_at",
      ])
      .where("runtime.machine_id", "=", identity.machineId)
      .where("runtime.owner_id", "=", identity.ownerId)
      .where("runtime.runtime_slot", "=", identity.runtimeSlot)
      .where("machine.clerk_user_id", "=", identity.ownerId)
      .where("machine.runtime_slot", "=", identity.runtimeSlot)
      .where("machine.status", "=", "running")
      .where("machine.activation_state", "=", "authorized")
      .where("machine.deleted_at", "is", null)
      .executeTakeFirst();
    if (!row) throw new AiFundedPolicyError("identity_mismatch");
    return {
      identity,
      enabled: row.enabled,
      revision: row.revision,
      allowedModelIds: parseModels(row.allowed_model_ids),
      monthlyBudgetMicrousd: Number(row.monthly_budget_microusd),
      expiresAt: row.expires_at,
      updatedAt: row.updated_at,
    };
  }

  async function updateGlobalPolicy(
    input: z.input<typeof GlobalPolicyUpdateSchema>,
  ): Promise<FundedAiGlobalPolicy> {
    const parsed = GlobalPolicyUpdateSchema.parse(input);
    const allowedModelIds = parsed.allowedModelIds;
    const updatedAt = now().toISOString();
    await options.db.ready;
    return options.db.transaction(async trx => {
      await sql`set local statement_timeout = '5000ms'`.execute(trx.executor);
      await sql`set local lock_timeout = '1000ms'`.execute(trx.executor);
      const previous = parsed.defaultUpstream
        ? await trx.executor.selectFrom("ai_funded_global_policy").select("default_upstream")
          .where("policy_id", "=", "default").where("revision", "=", parsed.expectedRevision)
          .forUpdate().executeTakeFirst()
        : undefined;
      if (parsed.defaultUpstream && !previous) throw new AiFundedPolicyError("revision_conflict");
      const row = await trx.executor.updateTable("ai_funded_global_policy").set({
        enabled: parsed.enabled,
        ...(parsed.defaultUpstream ? { default_upstream: parsed.defaultUpstream } : {}),
        allowed_model_ids: JSON.stringify(allowedModelIds),
        revision: parsed.expectedRevision + 1,
        updated_at: updatedAt,
      }).where("policy_id", "=", "default").where("revision", "=", parsed.expectedRevision)
        .returningAll().executeTakeFirst();
      if (!row) throw new AiFundedPolicyError("revision_conflict");
      if (previous && previous.default_upstream !== row.default_upstream) {
        await trx.executor.insertInto("ai_funded_global_upstream_audit").values({
          revision: row.revision, previous_upstream: previous.default_upstream,
          selected_upstream: row.default_upstream, created_at: updatedAt,
        }).execute();
      }
      await alignCustomerOrdinaryModels(trx, allowedModelIds, row.default_upstream, updatedAt);
      return FundedAiGlobalPolicySchema.parse({
        enabled: row.enabled,
        defaultUpstream: row.default_upstream,
        revision: row.revision,
        allowedModelIds,
        updatedAt: row.updated_at,
      });
    });
  }

  async function setRuntimePolicy(input: SetRuntimePolicyInput) {
    const parsed = RuntimePolicyUpdateSchema.parse(input);
    const identity = parsed.identity;
    const allowedModelIds = parsed.allowedModelIds;
    const policyTime = now();
    const at = policyTime.toISOString();
    return options.db.transaction(async (trx) => {
      const machine = await trx.executor.selectFrom("user_machines").select([
        "machine_id", "clerk_user_id", "runtime_slot", "status", "activation_state", "deleted_at",
      ]).where("machine_id", "=", identity.machineId).forUpdate().executeTakeFirst();
      if (!machine || machine.clerk_user_id !== identity.ownerId || machine.runtime_slot !== identity.runtimeSlot
        || machine.status !== "running" || machine.activation_state !== "authorized" || machine.deleted_at !== null) {
        throw new AiFundedPolicyError("identity_mismatch");
      }
      await trx.executor.insertInto("ai_funded_runtime_policies").values({
        machine_id: identity.machineId,
        owner_id: identity.ownerId,
        runtime_slot: identity.runtimeSlot,
        enabled: false,
        allowed_model_ids: "[]",
        monthly_budget_microusd: 0,
        expires_at: null,
        next_issue_at: "1970-01-01T00:00:00.000Z",
        revision: 0,
        created_at: at,
        updated_at: at,
      }).onConflict((conflict) => conflict.column("machine_id").doNothing()).execute();
      await trx.executor.insertInto("ai_funded_runtime_balances").values({
        machine_id: identity.machineId,
        owner_id: identity.ownerId,
        runtime_slot: identity.runtimeSlot,
        credit_balance_microusd: 0,
        promotional_balance_microusd: 0,
        addon_balance_microusd: 0,
        reserved_microusd: 0,
        funding_shortfall_microusd: 0,
        month_period_start: utcMonthStart(policyTime),
        month_spent_microusd: 0,
        month_reserved_microusd: 0,
        updated_at: at,
      }).onConflict((conflict) => conflict.column("machine_id").doNothing()).execute();
      const row = await trx.executor.updateTable("ai_funded_runtime_policies").set({
        enabled: parsed.enabled,
        allowed_model_ids: JSON.stringify(allowedModelIds),
        uses_free_model_default: false,
        monthly_budget_microusd: parsed.monthlyBudgetMicrousd,
        expires_at: parsed.expiresAt,
        revision: parsed.expectedRevision + 1,
        updated_at: at,
      }).where("machine_id", "=", identity.machineId).where("owner_id", "=", identity.ownerId)
        .where("runtime_slot", "=", identity.runtimeSlot).where("revision", "=", parsed.expectedRevision)
        .returningAll().executeTakeFirst();
      if (!row) throw new AiFundedPolicyError("revision_conflict");
      return {
        identity,
        enabled: row.enabled,
        revision: row.revision,
        allowedModelIds,
        monthlyBudgetMicrousd: Number(row.monthly_budget_microusd),
        expiresAt: row.expires_at,
        updatedAt: row.updated_at,
      };
    });
  }

  const issueCredential = createFundedCredentialIssuer({ db: options.db, now, tokenIdFactory, tokenSecretFactory,
    credentialTtlMs, issueCooldownMs, policyFreshnessMs, hashCredential, identitySchema: IdentitySchema, parseModels, intersectModels });

  async function revokeRuntimeCredential(input: { tokenId: string; identity: FundedAiIdentity }): Promise<boolean> {
    const identity = IdentitySchema.parse(input.identity);
    await options.db.ready;
    const result = await options.db.executor.updateTable("ai_runtime_credentials").set({ revoked_at: now().toISOString() })
      .where("token_id", "=", input.tokenId).where("owner_id", "=", identity.ownerId)
      .where("machine_id", "=", identity.machineId).where("runtime_slot", "=", identity.runtimeSlot)
      .where("revoked_at", "is", null).returning("token_id").executeTakeFirst();
    return result?.token_id === input.tokenId;
  }

  const metering = createAiFundedMeteringRepository({
    db: options.db,
    credentialHashSecret: options.credentialHashSecret,
    now,
    policyFreshnessMs,
    reservationTtlMs,
    inFlightTtlMs,
    reservationIdFactory: options.reservationIdFactory,
    freeFunding: options.freeFunding,
    ...(options.onFreeAllowanceRefused ? { onFreeAllowanceRefused: options.onFreeAllowanceRefused } : {}),
    verifyUpstream: options.verifyUpstream,
  });
  return {
    getGlobalPolicy,
    getRuntimePolicy,
    updateGlobalPolicy,
    setRuntimePolicy,
    issueRuntimeCredential: (identity: FundedAiIdentity, input?: { requestClass?: FundedAiRequestClass }) =>
      issueCredential(identity, false, input),
    // Internal sole fixed Jev probe. Admission/rate caps belong to the existing
    // probe service; this must not consume the VPS persistent issuance cooldown.
    issueJevProbeCredential: (identity: FundedAiIdentity) => issueCredential(identity, true),
    revokeRuntimeCredential,
    releaseExecutionAdmission: createFundedExecutionRecovery({ db: options.db, now }),
    releaseExecutionAdmissionBatch: createFundedExecutionBatch({ db: options.db, now }),
    recordTerminalOutcome: createFundedTerminalOutcome({ db: options.db, now }),
    ...metering,
  };
}

export type AiFundedPolicyRepository = ReturnType<typeof createAiFundedPolicyRepository>;
