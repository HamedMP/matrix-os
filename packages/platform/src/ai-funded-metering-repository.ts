import { isSpeechAuthorization } from "./speech/reservation-policy.js";
import { readUsageWaiverAudit } from "./ai-funded-usage-waiver-audit.js";
import { cleanupExpiredCustomerCharges, inventoryExpiredCustomerCharges } from "./ai-funded-customer-credit-cleanup.js";
import { isPostpaidAuthorization, readCustomerChargeRelease, releaseCustomerCharge } from "./ai-funded-customer-charge-release.js";
import { settlePostpaidUsage } from "./ai-funded-postpaid-settlement.js";
import { provenanceColumns, replaySettledFundedUsage, storedProvenanceMatches, type StoredUpstreamProvenance } from "./ai-funded-settlement-replay.js";
import { readFundedRecoveryAudit } from "./ai-funded-recovery-audit.js";
import { reconcileFundedTerminalAfterSettlement } from "./ai-funded-terminal-reconciliation.js";
import { withAccountDeletionOwnerLock } from './account-deletion/admission.js';
import { settleWaivedUsage } from './ai-funded-usage-waiver-settlement.js';
import { readUnknownUsageWaivers } from './ai-funded-usage-waiver-admission.js';
import { assertJevNoDispatchSettlement, type JevNoDispatchAttestation } from "./ai-funded-no-dispatch.js";
import { createHmac, randomUUID } from "node:crypto";
import { CleanupSchema, cleanupExpiredReservations as cleanupReservations } from "./ai-funded-reservation-cleanup.js";
import {
  FUNDED_TOKEN_PATTERN,
  FundedReferenceSchema,
  advanceMonthWindow,
  exactInteger,
  hashesEqual,
  parseModels,
  intersectModels,
  utcMonthStart,
  fundingSummary,
  recordUsageFunding,
  usageReservationLimit,
} from "./ai-funded-metering-helpers.js";
import { createFundedAuthorize, type FundedAuthorizeDependencies } from "./ai-funded-authorization.js";
import { FREE_MANAGED_MODEL_ID, grantFreeDailyAllowance, isFreeAllowanceEntryId, raiseEarlierFreeBudgetDefault, replaceRetiredFreeModelDefault, type FreeFundingConfig } from "./free-tier/funded-policy.js";
import { isFreePrepaidHold } from "./free-tier/prepaid-unknown-usage.js";
import { isFreeMetalRuntime } from "./free-tier/free-runtime.js";
import {
  FUNDED_AI_AUDIENCE,
  FUNDED_AI_SCOPE,
  FundedAiAuthorizationResponseSchema,
  FundedAiFinalizationRequestSchema,
  FundedAiFinalizationResponseSchema,
  FundedAiPolicyCheckRequestSchema,
  FundedAiPolicyCheckResponseSchema,
  FundedAiReleaseRequestSchema,
  FundedAiReleaseResponseSchema,
  FundedAiSettlementRequestSchema,
  FundedAiSettlementResponseSchema,
  FundedAiStartRequestSchema,
  FundedAiStartResponseSchema,
  IsoTimestampSchema,
  JEV_MODEL_ID,
  FundedAiChatAvailabilitySchema,
  type FundedAiFundingSummary,
  type FundedAiFinalizationResponse,
  type FundedAiPolicyCheckResponse,
  type FundedAiReleaseResponse,
  type FundedAiSettlementResponse,
  type FundedAiStartResponse,
  JevProvenanceSchema,
  type FundedAiUpstreamSelection,
} from "@matrix-os/contracts";
import { sql } from "kysely";
import { z } from "zod/v4";
import type { PlatformDB } from "./db.js";
import { AiFundedPolicyError } from "./ai-funded-policy-errors.js";
import { readCheckoutFundingSnapshot } from "./ai-funded-checkout-snapshot.js";
import { isBoundedPreviewProvisioningClass } from "./preview-runtime-access.js";
import {
  fundingSourceAvailability,
  debitAttributedPromotionalGrants,
  debitPromotionalGrants,
  reconcileExpiredPromotionalCredit,
  reservationDebitSplit,
} from "./ai-funded-reservation-sources.js";

const TOKEN_PATTERN = FUNDED_TOKEN_PATTERN;
const ReferenceSchema = FundedReferenceSchema;
const IdentitySchema = z.object({
  ownerId: ReferenceSchema,
  machineId: ReferenceSchema,
  runtimeSlot: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/),
}).strict();
const MoneySchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const ManualJevReviewSchema = z.object({
  reservationId: ReferenceSchema,
  tokenId: ReferenceSchema,
  expectedRequestId: ReferenceSchema,
  actualCostMicrousd: MoneySchema,
  evidenceRef: z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/),
  reviewer: ReferenceSchema,
}).strict();
const GrantSchema = z.object({
  entryId: ReferenceSchema,
  identity: IdentitySchema,
  kind: z.enum(["promotional_grant", "addon_grant"]),
  amountMicrousd: MoneySchema.min(1),
  sourceReference: ReferenceSchema,
  expiresAt: IsoTimestampSchema.nullable().optional().default(null),
}).strict().superRefine((value, ctx) => {
  if (value.kind === "addon_grant" && value.expiresAt !== null) {
    ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "Add-on credit cannot expire" });
  }
  if (value.entryId.startsWith("speech-monthly:")) {
    ctx.addIssue({ code: "custom", path: ["entryId"], message: "Reserved credit namespace" });
  }
});
const MAX_PROMOTIONAL_GRANTS_PER_RUNTIME = 64;

export const JEV_MANUAL_REVIEW_GRACE_MS = 10 * 60_000;

export interface AiFundedMeteringRepositoryOptions {
  db: PlatformDB;
  credentialHashSecret: string;
  now: () => Date;
  policyFreshnessMs: number;
  reservationTtlMs: number;
  inFlightTtlMs: number;
  reservationIdFactory?: () => string;
  freeFunding?: FreeFundingConfig;
  onFreeAllowanceRefused?: FundedAuthorizeDependencies["onFreeAllowanceRefused"];
  verifyUpstream?: (input: { ownerId: string; modelId: string; selection: FundedAiUpstreamSelection }) => Promise<boolean>;
}

// Monetary and cleanup responsibilities live in focused modules.

export function createAiFundedMeteringRepository(options: AiFundedMeteringRepositoryOptions) {
  if (!options.db || options.credentialHashSecret.length < 32) {
    throw new Error("Funded AI metering dependencies are misconfigured");
  }
  if (options.policyFreshnessMs < 1_000 || options.policyFreshnessMs > 5 * 60_000
    || options.reservationTtlMs < 30_000 || options.reservationTtlMs > 15 * 60_000
    || options.inFlightTtlMs < 60_000 || options.inFlightTtlMs > 60 * 60_000) {
    throw new Error("Funded AI metering time limits are misconfigured");
  }
  const reservationIdFactory = options.reservationIdFactory ?? randomUUID;
  const hashCredential = (credential: string) => createHmac("sha256", options.credentialHashSecret)
    .update(credential).digest("hex");

  async function getRuntimeFundingSummary(
    identityInput: z.input<typeof IdentitySchema>,
    projection: { includeChatAvailability?: true } = {},
  ) {
    const identity = IdentitySchema.parse(identityInput);
    const checked = options.now();
    const checkedAt = checked.toISOString();
    const currentPeriod = utcMonthStart(checked);
    await options.db.ready;
    // A free metal runtime's read can grant the daily allowance (ENG-520 P7), which takes the
    // account-deletion and billing owner locks; admission takes those before the funded owner lock,
    // so this read takes them first too. Paid reads keep their original single lock.
    const freeBeforeLock = await isFreeMetalRuntime(options.db.executor, identity.machineId);
    const inAdmissionOrder = <T>(outer: PlatformDB, work: (trx: PlatformDB, newWorkAllowed: boolean) => Promise<T>) => freeBeforeLock
      ? withAccountDeletionOwnerLock(outer, identity.ownerId, (trx, admission) => work(trx, admission.newWorkAllowed))
      : work(outer, true);
    return options.db.transaction(async (outer) => inAdmissionOrder(outer, async (trx, newWorkAllowed) => {
      // Match admission lock order before machine, balance, and grant row locks.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`funded-ai-owner:${identity.ownerId}`}, 0))`.execute(trx.executor);
      // Reread under the locks, as admission does: an upgrade while this read waited grants no free allowance.
      const free = await isFreeMetalRuntime(trx.executor, identity.machineId);
      if (free && !freeBeforeLock) throw new AiFundedPolicyError("busy");
      // A free runtime with no daily ceiling configured is refused every funded request, so it reads as not ready.
      const freeFundable = !free || options.freeFunding?.dailyFundedSpendMicrousd !== undefined;
      await readUnknownUsageWaivers(trx.executor, identity.ownerId);
      const machine = await trx.executor.selectFrom("user_machines").select([
        "clerk_user_id", "runtime_slot", "runtime_token_epoch", "provisioning_class",
        "status", "activation_state", "deleted_at",
      ]).where("machine_id", "=", identity.machineId).forUpdate().executeTakeFirst();
      const runtime = await trx.executor.selectFrom("ai_funded_runtime_policies")
        .select([
          "owner_id", "runtime_slot", "enabled", "allowed_model_ids", "monthly_budget_microusd",
          "expires_at", "revision", "uses_free_model_default",
        ])
        .where("machine_id", "=", identity.machineId).executeTakeFirst();
      const global = await trx.executor.selectFrom("ai_funded_global_policy")
        .selectAll().where("policy_id", "=", "default").executeTakeFirstOrThrow();
      if (!machine || !runtime || machine.clerk_user_id !== identity.ownerId
        || machine.runtime_slot !== identity.runtimeSlot || machine.status !== "running"
        || machine.activation_state !== "authorized" || machine.deleted_at !== null
        || runtime.owner_id !== identity.ownerId || runtime.runtime_slot !== identity.runtimeSlot) {
        throw new AiFundedPolicyError("identity_mismatch");
      }
      const preview = isBoundedPreviewProvisioningClass(machine.provisioning_class)
        ? await trx.executor.selectFrom("preview_runtime_allocations").selectAll()
          .where("machine_id", "=", identity.machineId).where("owner_id", "=", identity.ownerId)
          .where("runtime_slot", "=", identity.runtimeSlot)
          .where("runtime_token_epoch", "=", machine.runtime_token_epoch)
          .where("expires_at", ">", checkedAt).executeTakeFirst()
        : undefined;
      if (machine.provisioning_class !== "customer" && !preview) throw new AiFundedPolicyError("access_disabled");
      const previewRequestsAvailable = preview === undefined
        || preview.ai_requests_used < preview.ai_request_limit;
      const fundable = previewRequestsAvailable && freeFundable;
      const enabled = global.enabled && runtime.enabled && fundable
        && (runtime.expires_at === null || Date.parse(runtime.expires_at) > checked.getTime());
      // A free runtime reads its funding under the same model and allowance rules its admission uses. The
      // allowance is granted only while the runtime is fundable and its owner may start new work.
      if (free && enabled && newWorkAllowed) await grantFreeDailyAllowance(trx, identity, checked, grantCreditInTransaction);
      await trx.executor.updateTable("ai_funded_runtime_balances").set({
        ...advanceMonthWindow(currentPeriod),
        updated_at: checkedAt,
      }).where("machine_id", "=", identity.machineId)
        .where("owner_id", "=", identity.ownerId)
        .where("runtime_slot", "=", identity.runtimeSlot).execute();
      const balance = await reconcileExpiredPromotionalCredit(trx.executor, identity, checkedAt);
      // Runtimes registered under a retired free default model hold only that model.
      const runtimeModels = free
        ? await replaceRetiredFreeModelDefault(trx.executor, identity.machineId,
          { allowedModelIds: runtime.allowed_model_ids, revision: runtime.revision,
            systemDefault: runtime.uses_free_model_default }, checkedAt)
        : { allowedModelIds: runtime.allowed_model_ids, revision: runtime.revision };
      // Runtimes registered before the daily allowance may still hold an earlier default budget.
      const runtimeBudget = free
        ? await raiseEarlierFreeBudgetDefault(trx.executor, identity.machineId,
          { budgetMicrousd: exactInteger(runtime.monthly_budget_microusd), revision: runtimeModels.revision,
            systemDefault: runtime.uses_free_model_default }, checkedAt)
        : { budgetMicrousd: exactInteger(runtime.monthly_budget_microusd), revision: runtime.revision };
      const monthlyBudgetMicrousd = runtimeBudget.budgetMicrousd;
      const allowedModelIds = enabled
        ? intersectModels(parseModels(global.allowed_model_ids), parseModels(runtimeModels.allowedModelIds))
          .filter((model) => !free || model === FREE_MANAGED_MODEL_ID)
        : [];
      const funding = {
        ...fundingSummary(balance, monthlyBudgetMicrousd, checkedAt),
        ...(preview ? { previewQuota: {
          mode: "preview" as const,
          requestLimit: preview.ai_request_limit,
          requestsUsed: preview.ai_requests_used,
          requestsRemaining: preview.ai_request_limit - preview.ai_requests_used,
          maxConcurrency: 1 as const,
          expiresAt: preview.expires_at,
        } } : {}),
      };
      const sources = projection.includeChatAvailability
        ? await fundingSourceAvailability(trx.executor, identity, balance, checkedAt) : undefined;
      const chatAvailability = sources ? FundedAiChatAvailabilitySchema.parse({
        contractVersion: 1, asOf: checkedAt,
        eligibleBalanceMicrousd: fundable
          ? Math.min(sources.ceilingMicrousd,
            Math.max(0, funding.creditBalanceMicrousd - (funding.fundingShortfallMicrousd ?? 0)))
          : 0,
        availableBalanceMicrousd: fundable
          ? Math.min(sources.availableMicrousd, funding.remainingBalanceMicrousd)
          : 0,
      }) : undefined;
      return {
        funding,
        ...(chatAvailability ? { chatAvailability } : {}),
        policy: {
          enabled: enabled && allowedModelIds.length > 0,
          globalRevision: global.revision,
          runtimeRevision: runtimeBudget.revision,
          allowedModelIds: enabled ? allowedModelIds : [],
          monthlyBudgetMicrousd,
          checkedAt,
          staleAfter: new Date(checked.getTime() + options.policyFreshnessMs).toISOString(),
        },
      };
    }));
  }

  async function getCheckoutFundingSummary(
    identityInput: z.input<typeof IdentitySchema>,
    deadlineAtMs: number,
    projection: { includeChatAvailability?: true; projectExpiredCredit?: true } = {},
  ) {
    const identity = IdentitySchema.parse(identityInput);
    return readCheckoutFundingSnapshot({
      db: options.db, identity, checked: options.now(),
      freeFundingConfigured: options.freeFunding?.dailyFundedSpendMicrousd !== undefined,
      policyFreshnessMs: options.policyFreshnessMs, deadlineAtMs, ...projection,
    });
  }

  async function getFundingSummary(
    identityInput: z.input<typeof IdentitySchema>,
  ): Promise<FundedAiFundingSummary> {
    return (await getRuntimeFundingSummary(identityInput)).funding;
  }

  async function grantCreditInTransaction(
    transaction: PlatformDB,
    input: z.input<typeof GrantSchema>,
    createdAt = options.now().toISOString(),
  ) {
    const grant = GrantSchema.parse(input);
    const at = IsoTimestampSchema.parse(createdAt);
    if (grant.expiresAt !== null && grant.expiresAt <= at) {
      throw new AiFundedPolicyError("access_disabled");
    }
    await transaction.ready;
    await withAccountDeletionOwnerLock(transaction, grant.identity.ownerId, async (_locked, admission) => {
      if (!admission.newWorkAllowed) throw new AiFundedPolicyError("access_disabled");
    });
    const ownerPromotion = grant.kind === "promotional_grant"
      && (grant.entryId.startsWith("promotion:") || isFreeAllowanceEntryId(grant.entryId));
    if (ownerPromotion) {
      // Campaign grants and admission share one owner-wide lock namespace.
      // This serializes handoff with new reservations across every runtime.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`funded-ai-owner:${grant.identity.ownerId}`}, 0))`
        .execute(transaction.executor);
    }
    const machine = await transaction.executor.selectFrom("user_machines").select([
        "machine_id", "clerk_user_id", "runtime_slot", "deleted_at",
      ]).where("machine_id", "=", grant.identity.machineId).forUpdate().executeTakeFirst();
    if (!machine || machine.clerk_user_id !== grant.identity.ownerId
      || machine.runtime_slot !== grant.identity.runtimeSlot || machine.deleted_at !== null) {
      throw new AiFundedPolicyError("identity_mismatch");
    }
    if (ownerPromotion) {
      const global = await transaction.executor.selectFrom("ai_funded_global_policy")
        .select(["enabled", "allowed_model_ids"])
        .where("policy_id", "=", "default").forUpdate().executeTakeFirstOrThrow();
      const runtime = await transaction.executor.selectFrom("ai_funded_runtime_policies")
        .select(["enabled", "allowed_model_ids", "expires_at"])
        .where("machine_id", "=", grant.identity.machineId)
        .where("owner_id", "=", grant.identity.ownerId)
        .where("runtime_slot", "=", grant.identity.runtimeSlot)
        .forUpdate().executeTakeFirst();
      const eligible = runtime?.enabled === true && global.enabled
        && (runtime.expires_at === null || runtime.expires_at > at)
        && intersectModels(parseModels(global.allowed_model_ids), parseModels(runtime.allowed_model_ids)).length > 0;
      if (!eligible) throw new AiFundedPolicyError("access_disabled");
    }
    const inserted = await transaction.executor.insertInto("ai_funded_credit_ledger").values({
      entry_id: grant.entryId,
      owner_id: grant.identity.ownerId,
      machine_id: grant.identity.machineId,
      runtime_slot: grant.identity.runtimeSlot,
      kind: grant.kind,
      amount_microusd: grant.amountMicrousd,
      source_reference: grant.sourceReference,
      reservation_id: null,
      period_start: null,
      expires_at: grant.expiresAt,
      created_at: at,
    }).onConflict((conflict) => conflict.column("entry_id").doNothing())
      .returning("entry_id").executeTakeFirst();
    const stored = await transaction.executor.selectFrom("ai_funded_credit_ledger")
      .selectAll().where("entry_id", "=", grant.entryId).executeTakeFirstOrThrow();
    // Starter campaign identities are owner-wide. Replaying the same grant on
    // another owned runtime may hand off its unallocated remainder, never mint
    // another ledger entry or duplicate credit.
    if (stored.owner_id !== grant.identity.ownerId
      || (!ownerPromotion && (stored.machine_id !== grant.identity.machineId || stored.runtime_slot !== grant.identity.runtimeSlot))
      || stored.kind !== grant.kind
      || exactInteger(stored.amount_microusd) !== grant.amountMicrousd
      || stored.source_reference !== grant.sourceReference || stored.reservation_id !== null
      || stored.expires_at !== grant.expiresAt) {
      throw new AiFundedPolicyError("idempotency_conflict");
    }
    if (!inserted && ownerPromotion) {
      const location = await transaction.executor.selectFrom("ai_funded_promotional_grant_balances")
        .select(["machine_id", "runtime_slot"])
        .where("grant_entry_id", "=", grant.entryId).executeTakeFirstOrThrow();
      const machineIds = [...new Set([location.machine_id, grant.identity.machineId])].sort();
      await transaction.executor.selectFrom("ai_funded_runtime_balances")
        .select("machine_id").where("machine_id", "in", machineIds)
        .orderBy("machine_id").forUpdate().execute();
      const promotion = await transaction.executor.selectFrom("ai_funded_promotional_grant_balances")
        .selectAll().where("grant_entry_id", "=", grant.entryId).forUpdate().executeTakeFirstOrThrow();
      if (promotion.machine_id === grant.identity.machineId
        && promotion.runtime_slot === grant.identity.runtimeSlot) {
        return { ...grant, createdAt: stored.created_at };
      }
      const remaining = exactInteger(promotion.remaining_microusd);
      if (remaining > 0) {
        const activeAllocation = await transaction.executor
          .selectFrom("ai_funded_reservation_promotional_allocations as allocation")
          .innerJoin("ai_funded_usage_reservations as reservation", "reservation.reservation_id", "allocation.reservation_id")
          .select("allocation.reservation_id")
          .where("allocation.grant_entry_id", "=", grant.entryId)
          .where("reservation.status", "in", ["reserved", "starting", "in_flight", "settling"])
          .limit(1).executeTakeFirst();
        if (activeAllocation) throw new AiFundedPolicyError("rate_limited");
        const targetGrantCount = await transaction.executor.selectFrom("ai_funded_promotional_grant_balances")
          .select(({ fn }) => fn.countAll<number>().as("count"))
          .where("owner_id", "=", grant.identity.ownerId)
          .where("machine_id", "=", grant.identity.machineId)
          .where("runtime_slot", "=", grant.identity.runtimeSlot)
          .where("grant_entry_id", "!=", grant.entryId)
          .where("remaining_microusd", ">", 0).executeTakeFirstOrThrow();
        if (exactInteger(targetGrantCount.count) >= MAX_PROMOTIONAL_GRANTS_PER_RUNTIME) {
          throw new AiFundedPolicyError("rate_limited");
        }
        const sourceBalance = await transaction.executor.updateTable("ai_funded_runtime_balances").set({
          credit_balance_microusd: sql<number>`credit_balance_microusd - ${remaining}`,
          promotional_balance_microusd: sql<number>`promotional_balance_microusd - ${remaining}`,
          updated_at: at,
        }).where("owner_id", "=", promotion.owner_id)
          .where("machine_id", "=", promotion.machine_id)
          .where("runtime_slot", "=", promotion.runtime_slot)
          .where("credit_balance_microusd", ">=", remaining)
          .where("promotional_balance_microusd", ">=", remaining)
          .returning("machine_id").executeTakeFirst();
        if (!sourceBalance) throw new Error("Funded AI promotion source balance invariant violated");
        const targetBalance = await transaction.executor.updateTable("ai_funded_runtime_balances").set({
          credit_balance_microusd: sql<number>`credit_balance_microusd + ${remaining}`,
          promotional_balance_microusd: sql<number>`promotional_balance_microusd + ${remaining}`,
          updated_at: at,
        }).where("owner_id", "=", grant.identity.ownerId)
          .where("machine_id", "=", grant.identity.machineId)
          .where("runtime_slot", "=", grant.identity.runtimeSlot)
          .where(sql<boolean>`credit_balance_microusd <= ${Number.MAX_SAFE_INTEGER - remaining}`)
          .where(sql<boolean>`promotional_balance_microusd <= ${Number.MAX_SAFE_INTEGER - remaining}`)
          .returning("machine_id").executeTakeFirst();
        if (!targetBalance) throw new Error("Funded AI promotion target balance invariant violated");
        const moved = await transaction.executor.updateTable("ai_funded_promotional_grant_balances").set({
          machine_id: grant.identity.machineId,
          runtime_slot: grant.identity.runtimeSlot,
          updated_at: at,
          revision: promotion.revision + 1,
        }).where("grant_entry_id", "=", grant.entryId)
          .where("revision", "=", promotion.revision)
          .returning("grant_entry_id").executeTakeFirst();
        if (!moved) throw new Error("Funded AI promotion handoff invariant violated");
      }
    }
    if (inserted) {
      if (grant.kind === "promotional_grant") {
        await reconcileExpiredPromotionalCredit(transaction.executor, grant.identity, at);
        const activeGrantCount = await transaction.executor.selectFrom("ai_funded_promotional_grant_balances")
          .select(({ fn }) => fn.countAll<number>().as("count"))
          .where("owner_id", "=", grant.identity.ownerId)
          .where("machine_id", "=", grant.identity.machineId)
          .where("runtime_slot", "=", grant.identity.runtimeSlot)
          .where("remaining_microusd", ">", 0).executeTakeFirstOrThrow();
        if (exactInteger(activeGrantCount.count) >= MAX_PROMOTIONAL_GRANTS_PER_RUNTIME) {
          throw new AiFundedPolicyError("rate_limited");
        }
        await transaction.executor.insertInto("ai_funded_promotional_grant_balances").values({
          grant_entry_id: grant.entryId,
          owner_id: grant.identity.ownerId,
          machine_id: grant.identity.machineId,
          runtime_slot: grant.identity.runtimeSlot,
          remaining_microusd: grant.amountMicrousd,
          expires_at: grant.expiresAt,
          created_at: at,
          updated_at: at,
          revision: 0,
        }).execute();
      }
      const bucketUpdate = grant.kind === "promotional_grant"
        ? { promotional_balance_microusd: sql<number>`promotional_balance_microusd + ${grant.amountMicrousd}` }
        : { addon_balance_microusd: sql<number>`addon_balance_microusd + ${grant.amountMicrousd}` };
      const balance = await transaction.executor.updateTable("ai_funded_runtime_balances").set({
        credit_balance_microusd: sql<number>`credit_balance_microusd + ${grant.amountMicrousd}`,
        ...bucketUpdate,
        updated_at: at,
      }).where("machine_id", "=", grant.identity.machineId)
        .where("owner_id", "=", grant.identity.ownerId)
        .where("runtime_slot", "=", grant.identity.runtimeSlot)
        .where(sql<boolean>`credit_balance_microusd <= ${Number.MAX_SAFE_INTEGER - grant.amountMicrousd}`)
        .returning("machine_id").executeTakeFirst();
      if (!balance) throw new Error("Funded AI credit balance exceeds supported bounds");
    }
    return { ...grant, createdAt: stored.created_at };
  }

  async function grantCredit(input: z.input<typeof GrantSchema>) {
    await options.db.ready;
    const createdAt = options.now().toISOString();
    return options.db.transaction((trx) => grantCreditInTransaction(trx, input, createdAt));
  }

  async function checkPolicy(
    input: z.input<typeof FundedAiPolicyCheckRequestSchema>,
  ): Promise<FundedAiPolicyCheckResponse> {
    const request = FundedAiPolicyCheckRequestSchema.parse(input);
    const tokenMatch = TOKEN_PATTERN.exec(request.credential);
    if (!tokenMatch) throw new AiFundedPolicyError("unauthorized");
    const checked = options.now();
    const checkedAt = checked.toISOString();
    await options.db.ready;
    const row = await options.db.executor.selectFrom("ai_runtime_credentials as credential")
      .innerJoin("ai_funded_runtime_policies as runtime", "runtime.machine_id", "credential.machine_id")
      .innerJoin("user_machines as machine", "machine.machine_id", "credential.machine_id")
      .leftJoin("ai_funded_credit_restrictions as restriction", "restriction.machine_id", "credential.machine_id")
      .innerJoin("ai_funded_global_policy as global_policy", (join) => (
        join.on("global_policy.policy_id", "=", "default")
      ))
      .select([
        "credential.token_id", "credential.token_hash", "credential.owner_id", "credential.machine_id",
        "credential.runtime_slot", "credential.audience", "credential.scope", "credential.expires_at",
        "credential.revoked_at", "credential.runtime_token_epoch as credential_runtime_token_epoch",
        "runtime.owner_id as runtime_owner_id",
        "runtime.runtime_slot as policy_runtime_slot", "runtime.enabled as runtime_enabled",
        "runtime.expires_at as runtime_expires_at", "runtime.revision as runtime_revision",
        "runtime.allowed_model_ids as runtime_models", "runtime.monthly_budget_microusd",
        "machine.clerk_user_id", "machine.runtime_slot as machine_runtime_slot",
        "machine.runtime_token_epoch as machine_runtime_token_epoch", "machine.provisioning_class", "machine.status",
        "machine.activation_state", "machine.deleted_at", "global_policy.enabled as global_enabled",
        "global_policy.revision as global_revision", "global_policy.allowed_model_ids as global_models",
        "restriction.debt_microusd as funding_debt_microusd", "restriction.frozen as funding_frozen",
      ])
      .where("credential.token_id", "=", tokenMatch[1])
      .where("global_policy.policy_id", "=", "default")
      .executeTakeFirst();
    if (!row || !hashesEqual(row.token_hash, hashCredential(request.credential))
      || row.revoked_at !== null || Date.parse(row.expires_at) <= checked.getTime()
      || row.audience !== FUNDED_AI_AUDIENCE || row.scope !== FUNDED_AI_SCOPE
      || row.clerk_user_id !== row.owner_id || row.machine_runtime_slot !== row.runtime_slot
      || row.credential_runtime_token_epoch !== row.machine_runtime_token_epoch
      || row.status !== "running" || row.activation_state !== "authorized" || row.deleted_at !== null
      || row.runtime_owner_id !== row.owner_id || row.policy_runtime_slot !== row.runtime_slot) {
      throw new AiFundedPolicyError("unauthorized");
    }
    if (isBoundedPreviewProvisioningClass(row.provisioning_class)) {
      const allocation = await options.db.executor.selectFrom("preview_runtime_allocations").select("machine_id")
        .where("machine_id", "=", row.machine_id).where("owner_id", "=", row.owner_id)
        .where("runtime_slot", "=", row.runtime_slot)
        .where("runtime_token_epoch", "=", row.machine_runtime_token_epoch)
        .where("expires_at", ">", checkedAt).executeTakeFirst();
      if (!allocation) throw new AiFundedPolicyError("access_disabled");
    } else if (row.provisioning_class !== "customer") {
      throw new AiFundedPolicyError("access_disabled");
    }
    if (!row.global_enabled || !row.runtime_enabled
      || row.funding_frozen === true || exactInteger(row.funding_debt_microusd ?? 0) > 0
      || (row.runtime_expires_at !== null && Date.parse(row.runtime_expires_at) <= checked.getTime())) {
      throw new AiFundedPolicyError("access_disabled");
    }
    const free = row.provisioning_class === "customer" && await isFreeMetalRuntime(options.db.executor, row.machine_id);
    const allowedModelIds = intersectModels(parseModels(row.global_models), parseModels(row.runtime_models))
      .filter((model) => !free || model === FREE_MANAGED_MODEL_ID);
    if (!allowedModelIds.includes(request.modelId)) throw new AiFundedPolicyError("model_not_allowed");
    return FundedAiPolicyCheckResponseSchema.parse({
      contractVersion: 1,
      authorized: true,
      // A free runtime is never charged after the fact, so the relay asks it for a prepaid hold.
      ...(free ? { customerBilling: "prepaid" as const } : {}),
      identity: {
        tokenId: row.token_id,
        ownerId: row.owner_id,
        machineId: row.machine_id,
        runtimeSlot: row.runtime_slot,
        audience: FUNDED_AI_AUDIENCE,
        scope: FUNDED_AI_SCOPE,
        expiresAt: row.expires_at,
      },
      policy: {
        enabled: true,
        globalRevision: row.global_revision,
        runtimeRevision: row.runtime_revision,
        allowedModelIds,
        monthlyBudgetMicrousd: exactInteger(row.monthly_budget_microusd),
        checkedAt,
        staleAfter: new Date(checked.getTime() + options.policyFreshnessMs).toISOString(),
      },
    });
  }

  const authorize = createFundedAuthorize({
    db: options.db,
    now: options.now,
    hashCredential,
    reservationIdFactory,
    reservationTtlMs: options.reservationTtlMs,
    policyFreshnessMs: options.policyFreshnessMs,
    freeFunding: { ...options.freeFunding, grantCreditInTransaction },
    ...(options.onFreeAllowanceRefused ? { onFreeAllowanceRefused: options.onFreeAllowanceRefused } : {}),
    verifyUpstream: options.verifyUpstream,
  });

  async function startReservation(
    input: z.input<typeof FundedAiStartRequestSchema>,
  ): Promise<FundedAiStartResponse> {
    const request = FundedAiStartRequestSchema.parse(input);
    await options.db.ready;
    return options.db.transaction(async (trx) => {
      const locator = await trx.executor.selectFrom("ai_funded_usage_reservations")
        .select(sql<null>`pg_advisory_xact_lock(hashtextextended('funded-ai-owner:' || owner_id, 0))`.as("locked"))
        .where("reservation_id", "=", request.reservationId).where("token_id", "=", request.tokenId).executeTakeFirst();
      if (!locator) throw new AiFundedPolicyError("unauthorized");
      // Read the row in a new statement after the owner lock has been acquired.
      const reservation = await trx.executor.selectFrom("ai_funded_usage_reservations")
        .selectAll().where("reservation_id", "=", request.reservationId)
        .where("token_id", "=", request.tokenId).forUpdate().executeTakeFirst();
      if (!reservation || isSpeechAuthorization(reservation.authorization_response)) throw new AiFundedPolicyError("unauthorized");
      if (reservation.terminal_outcome !== null || reservation.execution_admission_release !== null || reservation.charge_waiver !== null || reservation.customer_charge_release !== null) throw new AiFundedPolicyError("reservation_closed");
      if (reservation.selected_upstream === "aws_bedrock"
        && !FundedAiAuthorizationResponseSchema.parse(JSON.parse(reservation.authorization_response)).reservation.bedrockRouteFingerprint) {
        // Pre-rollout holds can be released or settled, but cannot start or replay a start without a pin.
        throw new AiFundedPolicyError("access_disabled");
      }
      if (reservation.status === "in_flight") {
        if (reservation.start_response === null) throw new Error("In-flight reservation is missing its response");
        const saved = FundedAiStartResponseSchema.parse(JSON.parse(reservation.start_response));
        if (saved.executionId !== request.executionId) throw new AiFundedPolicyError("idempotency_conflict");
        return saved;
      }
      if (reservation.status !== "reserved") throw new AiFundedPolicyError("reservation_closed");
      // Owner/row lock waits can outlive admission. Use the locked instant for
      // expiry and the immutable start evidence consumed by terminal recovery.
      const checked = options.now();
      const checkedAt = checked.toISOString();
      if (Date.parse(reservation.expires_at) <= checked.getTime()) {
        throw new AiFundedPolicyError("reservation_expired");
      }
      const expiresAt = new Date(checked.getTime() + options.inFlightTtlMs).toISOString();
      const response = FundedAiStartResponseSchema.parse({
        contractVersion: 1,
        reservationId: reservation.reservation_id,
        requestId: reservation.request_id,
        tokenId: reservation.token_id,
        startedAt: checkedAt,
        expiresAt,
        status: "in_flight",
        ...(request.executionId ? { executionId: request.executionId } : {}),
      });
      const updated = await trx.executor.updateTable("ai_funded_usage_reservations").set({
        status: "in_flight",
        started_at: checkedAt,
        expires_at: expiresAt,
        start_response: JSON.stringify(response),
      }).where("reservation_id", "=", reservation.reservation_id).where("status", "=", "reserved")
        .returning("reservation_id").executeTakeFirst();
      if (!updated) throw new AiFundedPolicyError("reservation_closed");
      return response;
    });
  }

  async function settleReservation(
    input: z.input<typeof FundedAiSettlementRequestSchema>,
  ): Promise<FundedAiSettlementResponse> {
    const request = FundedAiSettlementRequestSchema.parse(input);
    return (await settleReservationInternal(request, "exact")).response;
  }

  async function settleReservationInternal(request: {
    reservationId: string;
    tokenId: string;
    actualCostMicrousd: number | null;
    customerCharge?: "waived";
    jevProvenance?: z.infer<typeof JevProvenanceSchema>;
    upstreamProvenance?: StoredUpstreamProvenance;
    manualReview?: { expectedRequestId: string; evidenceRef: string; reviewer: string };
    notDispatched?: JevNoDispatchAttestation;
  }, finalizationMode: "exact" | "conservative"): Promise<{
    response: FundedAiSettlementResponse;
    finalizationMode: "exact" | "conservative";
  }> {
    await options.db.ready;
    const result = await options.db.transaction(async (trx) => {
      const locator = await trx.executor.selectFrom("ai_funded_usage_reservations")
        .select(["machine_id", "owner_id", "authorization_response"]).where("reservation_id", "=", request.reservationId)
        .where("token_id", "=", request.tokenId).executeTakeFirst();
      if (!locator || isSpeechAuthorization(locator.authorization_response)) throw new AiFundedPolicyError("unauthorized");
      // Serialize with audited waiver/admission before locking the reservation.
      // Machine FK checks during ledger insertion must not invert waiver's machine/row locks.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`funded-ai-owner:${locator.owner_id}`}, 0))`.execute(trx.executor);
      // Add-on grants hold the machine before touching its balance. Acquire it
      // before request/balance locks. NO KEY UPDATE still serializes machine
      // writes while allowing a balance-first refund's ledger FK KEY SHARE.
      await trx.executor.selectFrom("user_machines").select("machine_id")
        .where("machine_id", "=", locator.machine_id).forNoKeyUpdate().executeTakeFirstOrThrow();
      const runtime = await trx.executor.selectFrom("ai_funded_runtime_policies")
        .select(["monthly_budget_microusd"]).where("machine_id", "=", locator.machine_id)
        .executeTakeFirstOrThrow();
      const reservation = await trx.executor.selectFrom("ai_funded_usage_reservations")
        .selectAll().where("reservation_id", "=", request.reservationId)
        .where("token_id", "=", request.tokenId).forUpdate().executeTakeFirstOrThrow();
      // Refund/dispute transactions may own this balance without the funded
      // owner lock. Wait for them before making any time-sensitive decisions.
      await trx.executor.selectFrom("ai_funded_runtime_balances").select("machine_id")
        .where("machine_id", "=", locator.machine_id).forUpdate().executeTakeFirstOrThrow();
      if (isSpeechAuthorization(reservation.authorization_response)) throw new AiFundedPolicyError("unauthorized");
      // Lock waits may cross request/grant expiry or the UTC billing month.
      // All settlement decisions and audit timestamps use this locked instant.
      const checked = options.now();
      const checkedAt = checked.toISOString();
      if (reservation.execution_admission_release !== null && reservation.customer_charge_release === null) readFundedRecoveryAudit(reservation);
      const reserved = exactInteger(reservation.reserved_microusd);
      const usageLimit = usageReservationLimit(reservation.authorization_response);
      const storedJevPricingVersion = reservation.model_id === JEV_MODEL_ID
        ? FundedAiAuthorizationResponseSchema.parse(JSON.parse(reservation.authorization_response))
          .reservation.jevPricingVersion
        : undefined;
      if (request.notDispatched) assertJevNoDispatchSettlement({
        attestation: request.notDispatched, modelId: reservation.model_id, usageLimit,
        storedPricingVersion: storedJevPricingVersion, requestId: reservation.request_id,
        actualCostMicrousd: request.actualCostMicrousd, finalizationMode,
        hasProviderProvenance: request.jevProvenance !== undefined,
      });
      if (reservation.model_id !== JEV_MODEL_ID && request.jevProvenance !== undefined) {
        throw new AiFundedPolicyError("idempotency_conflict");
      }
      if (reservation.model_id === JEV_MODEL_ID && request.upstreamProvenance !== undefined) {
        throw new AiFundedPolicyError("idempotency_conflict");
      }
      if (reservation.selected_upstream !== null && finalizationMode === "exact"
        && request.upstreamProvenance?.upstream !== reservation.selected_upstream) {
        throw new AiFundedPolicyError("idempotency_conflict");
      }
      if (reservation.selected_upstream === "aws_bedrock" && finalizationMode === "exact") {
        const pinnedRoute = FundedAiAuthorizationResponseSchema.parse(JSON.parse(reservation.authorization_response))
          .reservation.bedrockRouteFingerprint;
        if (request.upstreamProvenance?.bedrockRouteFingerprint !== pinnedRoute) {
          throw new AiFundedPolicyError("idempotency_conflict");
        }
      }
      if (reservation.model_id === JEV_MODEL_ID) {
        if (request.jevProvenance !== undefined
          && (storedJevPricingVersion === undefined
            || request.jevProvenance.pricingVersion !== storedJevPricingVersion)) {
          throw new AiFundedPolicyError("idempotency_conflict");
        }
        if (storedJevPricingVersion !== undefined && !request.manualReview && !request.notDispatched
          && finalizationMode === "exact" && request.jevProvenance === undefined) {
          throw new AiFundedPolicyError("idempotency_conflict");
        }
      }
      if (request.manualReview) {
        if (reservation.model_id !== JEV_MODEL_ID || usageLimit === null
          || reservation.request_id !== request.manualReview.expectedRequestId) {
          throw new AiFundedPolicyError("idempotency_conflict");
        }
        if (reservation.status === "in_flight"
          && Date.parse(reservation.expires_at) + JEV_MANUAL_REVIEW_GRACE_MS > checked.getTime()) {
          throw new AiFundedPolicyError("rate_limited");
        }
      }
      const postpaid = isPostpaidAuthorization(reservation);
      if (request.customerCharge && !postpaid) throw new AiFundedPolicyError("idempotency_conflict");
      if ((postpaid || reservation.customer_charge_release !== null) && finalizationMode === "exact") {
        const response = await settlePostpaidUsage(trx.executor, reservation, request.actualCostMicrousd!,
          exactInteger(runtime.monthly_budget_microusd), checkedAt, request);
        return { response, finalizationMode: "exact" } as const;
      }
      if (finalizationMode === "conservative" && usageLimit === null && !postpaid
        && reservation.status === "settled" && reservation.customer_charge_release === null && reservation.charge_waiver === null) {
        // Old strict requests may already have an immutable full-hold receipt.
        // Replaying it does not authorize another conservative charge.
        return replaySettledFundedUsage(reservation, { ...request, actualCostMicrousd: reserved });
      }
      if (finalizationMode === "conservative") {
        if (reservation.customer_charge_release !== null) readCustomerChargeRelease(reservation);
        else if (reservation.charge_waiver !== null) readUsageWaiverAudit(reservation);
        else {
          if (reservation.status !== "in_flight" || reservation.actual_microusd !== null) throw new AiFundedPolicyError("reservation_closed");
          // A free prepaid hold stays reserved and blocking; only its sweep releases it.
          if (!await isFreePrepaidHold(trx.executor, reservation)) {
            await releaseCustomerCharge(trx.executor, reservation, "usage_unknown", checkedAt);
          }
        }
        // Commit the customer release while explicitly retaining unknown provider cost.
        // The legacy finalization wire cannot truthfully return an exact amount here.
        return { usageUnknown: true } as const;
      }
      const actualCostMicrousd = request.actualCostMicrousd ?? reserved;
      if (reservation.charge_waiver !== null) {
        const response = await settleWaivedUsage(trx.executor, reservation, actualCostMicrousd,
          exactInteger(runtime.monthly_budget_microusd), checkedAt,
          request.jevProvenance ?? request.upstreamProvenance, request.manualReview);
        return { response, finalizationMode: "exact" } as const;
      }
      if (reservation.status === "settled") {
        return replaySettledFundedUsage(reservation, { ...request, actualCostMicrousd });
      }
      if (reservation.status !== "in_flight" && reservation.status !== "expired") {
        throw new AiFundedPolicyError("reservation_closed");
      }
      if (reservation.status === "expired" || (usageLimit === null && Date.parse(reservation.expires_at) <= checked.getTime())) {
        throw new AiFundedPolicyError("reservation_expired");
      }
      if (actualCostMicrousd > (usageLimit ?? reserved)) throw new AiFundedPolicyError("over_settlement");
      const customerCostMicrousd = Math.min(actualCostMicrousd, reserved);
      const reservationIdentity = {
        ownerId: reservation.owner_id,
        machineId: reservation.machine_id,
        runtimeSlot: reservation.runtime_slot,
      };
      // Reconcile while the locked reservation is still active so explicit
      // per-grant allocations remain protected. Legacy NULL attribution has no
      // such protection, making expired backing unavailable before debit split.
      await reconcileExpiredPromotionalCredit(
        trx.executor,
        reservationIdentity,
        checkedAt,
      );
      const claimed = await trx.executor.updateTable("ai_funded_usage_reservations")
        .set({ status: "settling" }).where("reservation_id", "=", reservation.reservation_id)
        .where("status", "=", "in_flight").returning("reservation_id").executeTakeFirst();
      if (!claimed) {
        const latest = await trx.executor.selectFrom("ai_funded_usage_reservations").selectAll()
          .where("reservation_id", "=", reservation.reservation_id).executeTakeFirstOrThrow();
        if (latest.status === "settled" && exactInteger(latest.actual_microusd) === actualCostMicrousd
          && latest.settlement_response !== null
          && storedProvenanceMatches(latest, request.jevProvenance ?? request.upstreamProvenance)
          && (!request.manualReview || (latest.manual_review_evidence_ref === request.manualReview.evidenceRef
            && latest.manual_review_actor === request.manualReview.reviewer))) {
          return {
            response: FundedAiSettlementResponseSchema.parse(JSON.parse(latest.settlement_response)),
            finalizationMode: latest.finalization_mode === "conservative" ? "conservative" : "exact",
          } as const;
        }
        if (latest.status === "settled") throw new AiFundedPolicyError("idempotency_conflict");
        if (latest.status === "settling") throw new AiFundedPolicyError("rate_limited");
        throw new AiFundedPolicyError("reservation_closed");
      }
      const currentPeriod = utcMonthStart(checked);
      const currentBalance = await trx.executor.updateTable("ai_funded_runtime_balances").set({
        ...advanceMonthWindow(currentPeriod),
        updated_at: checkedAt,
      }).where("machine_id", "=", locator.machine_id).returningAll().executeTakeFirstOrThrow();
      const { promotionalDebit, addonDebit, attributed } = await reservationDebitSplit(
        trx.executor,
        reservationIdentity,
        reservation,
        customerCostMicrousd,
        currentBalance,
      );
      let appliedPromotionalDebit = promotionalDebit;
      if (attributed) {
        await debitAttributedPromotionalGrants(
          trx.executor,
          reservation.reservation_id,
          promotionalDebit,
          checkedAt,
        );
      } else {
        appliedPromotionalDebit = await debitPromotionalGrants(
          trx.executor,
          reservationIdentity,
          promotionalDebit,
          checkedAt,
        );
      }
      const chargedMicrousd = appliedPromotionalDebit + addonDebit;
      if (attributed && chargedMicrousd !== customerCostMicrousd) {
        throw new Error("Funded AI attributed reservation debit invariant violated");
      }
      // A migrated reservation may lack source attribution. Charge every live,
      // unprotected source that can be proven and persist the remainder as a
      // contra-credit shortfall so full provider usage is never made spendable.
      await recordUsageFunding(
        trx.executor,
        reservation,
        actualCostMicrousd,
        appliedPromotionalDebit,
        addonDebit,
        checkedAt,
        usageLimit !== null,
      );
      const updated = await trx.executor.updateTable("ai_funded_usage_reservations").set({
        status: "settled",
        actual_microusd: actualCostMicrousd,
        ...provenanceColumns(request.jevProvenance ?? request.upstreamProvenance),
        settled_at: checkedAt,
        finalization_mode: finalizationMode,
        ...(request.manualReview ? {
          manual_review_evidence_ref: request.manualReview.evidenceRef,
          manual_review_actor: request.manualReview.reviewer,
          manual_reviewed_at: checkedAt,
        } : {}),
      }).where("reservation_id", "=", reservation.reservation_id).where("status", "=", "settling")
        .returningAll().executeTakeFirstOrThrow();
      const monthlyBudget = exactInteger(runtime.monthly_budget_microusd);
      const balance = await reconcileExpiredPromotionalCredit(trx.executor, {
        ownerId: reservation.owner_id,
        machineId: reservation.machine_id,
        runtimeSlot: reservation.runtime_slot,
      }, checkedAt);
      const funding = fundingSummary(balance, monthlyBudget, checkedAt);
      const response = FundedAiSettlementResponseSchema.parse({
        contractVersion: 1,
        reservationId: updated.reservation_id,
        requestId: updated.request_id,
        tokenId: updated.token_id,
        actualCostMicrousd,
        releasedMicrousd: reserved - customerCostMicrousd,
        ...(usageLimit !== null ? {
          chargedCostMicrousd: chargedMicrousd,
          matrixAbsorbedMicrousd: actualCostMicrousd - chargedMicrousd,
        } : {}),
        remainingBalanceMicrousd: funding.remainingBalanceMicrousd,
        remainingBudgetMicrousd: funding.remainingBudgetMicrousd,
        funding,
        settledAt: checkedAt,
        status: "settled",
      });
      await trx.executor.updateTable("ai_funded_usage_reservations")
        .set({ settlement_response: JSON.stringify(response) })
        .where("reservation_id", "=", reservation.reservation_id).execute();
      return { response, finalizationMode } as const;
    });
    if ("usageUnknown" in result) throw new AiFundedPolicyError("unavailable");
    if (finalizationMode === "exact") await reconcileFundedTerminalAfterSettlement(options.db, request, options.now);
    return result;
  }

  async function finalizeReservation(
    input: z.input<typeof FundedAiFinalizationRequestSchema>,
  ): Promise<FundedAiFinalizationResponse> {
    const request = FundedAiFinalizationRequestSchema.parse(input);
    const settlement = await settleReservationInternal({
      reservationId: request.reservationId,
      tokenId: request.tokenId,
      actualCostMicrousd: request.mode === "not_dispatched" ? 0 : request.mode === "exact" ? request.actualCostMicrousd : null,
      ...(request.mode === "not_dispatched" ? { notDispatched: {
        expectedRequestId: request.expectedRequestId, jevPricingVersion: request.jevPricingVersion,
      } } : {}),
      ...(request.mode === "exact" && request.customerCharge ? { customerCharge: request.customerCharge } : {}),
      ...(request.mode === "exact" && request.jevProvenance
        ? { jevProvenance: request.jevProvenance } : {}),
      ...(request.mode === "exact" && request.upstreamProvenance
        ? { upstreamProvenance: request.upstreamProvenance } : {}),
    }, request.mode === "not_dispatched" ? "exact" : request.mode);
    return FundedAiFinalizationResponseSchema.parse({
      ...settlement.response,
      finalizationMode: settlement.finalizationMode,
    });
  }

  async function reconcileUnknownJevUsage(input: z.input<typeof ManualJevReviewSchema>): Promise<FundedAiFinalizationResponse> {
    const request = ManualJevReviewSchema.parse(input);
    const settlement = await settleReservationInternal({
      reservationId: request.reservationId,
      tokenId: request.tokenId,
      actualCostMicrousd: request.actualCostMicrousd,
      manualReview: {
        expectedRequestId: request.expectedRequestId,
        evidenceRef: request.evidenceRef,
        reviewer: request.reviewer,
      },
    }, "exact");
    return FundedAiFinalizationResponseSchema.parse({
      ...settlement.response,
      finalizationMode: settlement.finalizationMode,
    });
  }

  async function releaseReservation(
    input: z.input<typeof FundedAiReleaseRequestSchema>,
  ): Promise<FundedAiReleaseResponse> {
    const request = FundedAiReleaseRequestSchema.parse(input);
    const checked = options.now();
    const checkedAt = checked.toISOString();
    const currentPeriod = utcMonthStart(checked);
    await options.db.ready;
    return options.db.transaction(async (trx) => {
      const locator = await trx.executor.selectFrom("ai_funded_usage_reservations")
        .select(["machine_id", "authorization_response"]).where("reservation_id", "=", request.reservationId)
        .where("token_id", "=", request.tokenId).executeTakeFirst();
      if (!locator || isSpeechAuthorization(locator.authorization_response)) throw new AiFundedPolicyError("unauthorized");
      const runtime = await trx.executor.selectFrom("ai_funded_runtime_policies")
        .select("monthly_budget_microusd").where("machine_id", "=", locator.machine_id)
        .executeTakeFirstOrThrow();
      const reservation = await trx.executor.selectFrom("ai_funded_usage_reservations")
        .selectAll().where("reservation_id", "=", request.reservationId)
        .where("token_id", "=", request.tokenId).forUpdate().executeTakeFirstOrThrow();
      if (isSpeechAuthorization(reservation.authorization_response)) throw new AiFundedPolicyError("unauthorized");
      if (reservation.status === "released") {
        if (reservation.release_reason !== request.reason || reservation.release_response === null) {
          throw new AiFundedPolicyError("idempotency_conflict");
        }
        return FundedAiReleaseResponseSchema.parse(JSON.parse(reservation.release_response));
      }
      if (reservation.status !== "reserved") throw new AiFundedPolicyError("reservation_closed");
      if (Date.parse(reservation.expires_at) <= checked.getTime()) {
        throw new AiFundedPolicyError("reservation_expired");
      }
      const claimed = await trx.executor.updateTable("ai_funded_usage_reservations")
        .set({ status: "releasing" }).where("reservation_id", "=", reservation.reservation_id)
        .where("status", "=", "reserved").returning("reservation_id").executeTakeFirst();
      if (!claimed) {
        const latest = await trx.executor.selectFrom("ai_funded_usage_reservations")
          .select(["status", "release_reason", "release_response"])
          .where("reservation_id", "=", reservation.reservation_id).executeTakeFirstOrThrow();
        if (latest.status === "released" && latest.release_reason === request.reason
          && latest.release_response !== null) {
          return FundedAiReleaseResponseSchema.parse(JSON.parse(latest.release_response));
        }
        if (latest.status === "releasing") throw new AiFundedPolicyError("rate_limited");
        throw new AiFundedPolicyError("reservation_closed");
      }
      const reset = await trx.executor.updateTable("ai_funded_runtime_balances").set({
        ...advanceMonthWindow(currentPeriod),
        updated_at: checkedAt,
      }).where("machine_id", "=", locator.machine_id).returning("machine_id").executeTakeFirst();
      if (!reset) throw new AiFundedPolicyError("access_disabled");
      const reserved = exactInteger(reservation.reserved_microusd);
      const releasedBalance = await trx.executor.updateTable("ai_funded_runtime_balances").set({
        reserved_microusd: sql<number>`reserved_microusd - ${reserved}`,
        month_reserved_microusd: sql<number>`CASE WHEN month_period_start = ${reservation.period_start} THEN month_reserved_microusd - ${reserved} ELSE month_reserved_microusd END`,
        updated_at: checkedAt,
      }).where("machine_id", "=", reservation.machine_id)
        .where(sql<boolean>`reserved_microusd >= ${reserved}`).returningAll().executeTakeFirst();
      if (!releasedBalance) throw new Error("Funded AI balance invariant violated");
      const balance = await reconcileExpiredPromotionalCredit(trx.executor, {
        ownerId: reservation.owner_id,
        machineId: reservation.machine_id,
        runtimeSlot: reservation.runtime_slot,
      }, checkedAt);
      const funding = fundingSummary(balance, exactInteger(runtime.monthly_budget_microusd), checkedAt);
      const response = FundedAiReleaseResponseSchema.parse({
        contractVersion: 1,
        reservationId: reservation.reservation_id,
        requestId: reservation.request_id,
        tokenId: reservation.token_id,
        releasedMicrousd: reserved,
        releasedAt: checkedAt,
        reason: request.reason,
        status: "released",
        funding,
      });
      const updated = await trx.executor.updateTable("ai_funded_usage_reservations").set({
        status: "released",
        release_reason: request.reason,
        released_at: checkedAt,
        release_response: JSON.stringify(response),
      }).where("reservation_id", "=", reservation.reservation_id).where("status", "=", "releasing")
        .returning("reservation_id").executeTakeFirst();
      if (!updated) throw new Error("Funded AI reservation invariant violated");
      return response;
    });
  }

  const cleanupExpiredReservations = (input: z.input<typeof CleanupSchema>) => cleanupReservations(options, input);

  return {
    getFundingSummary,
    getRuntimeFundingSummary,
    getCheckoutFundingSummary,
    checkPolicy,
    authorize,
    startReservation,
    settleReservation,
    finalizeReservation,
    reconcileUnknownJevUsage,
    releaseReservation,
    cleanupExpiredReservations,
    cleanupExpiredCustomerCharges: (input: { limit: number }) => cleanupExpiredCustomerCharges(options, input),
    inventoryExpiredCustomerCharges: (input: Parameters<typeof inventoryExpiredCustomerCharges>[1]) => inventoryExpiredCustomerCharges(options, input),
    grantCredit,
    grantCreditInTransaction,
  };
}
