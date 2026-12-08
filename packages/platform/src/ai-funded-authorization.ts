import { cleanupOwnerCustomerCharges } from "./ai-funded-customer-credit-cleanup.js";
import { withAccountDeletionFundingLock, withAccountDeletionOwnerLock } from './account-deletion/admission.js';
/**
 * Funded AI authorization: the single owner-wide admission point before a
 * reservation. Under an owner advisory lock it checks the credential, runtime
 * policy, and balance ceilings, applies interactive priority, and reserves the
 * hold with its funding sources, all in one transaction. Extracted from the
 * metering repository so that file stays under the large-file limit.
 */
import { recoverTerminalOutcomes } from "./ai-funded-recovery-lifecycle.js";
import { createHash } from "node:crypto";
import {
  FUNDED_AI_AUDIENCE,
  FUNDED_AI_SCOPE,
  FundedAiAuthorizationRequestSchema,
  FundedAiAuthorizationResponseSchema,
  type FundedAiAuthorizationResponse,
  type FundedAiPriorityReason,
  type FundedAiUpstreamSelection,
} from "@matrix-os/contracts";
import { sql } from "kysely";
import type { z } from "zod/v4";
import type { PlatformDB } from "./db.js";
import { AiFundedPolicyError } from "./ai-funded-policy-errors.js";
import {
  FUNDED_TOKEN_PATTERN,
  FundedReferenceSchema,
  advanceMonthWindow,
  exactInteger,
  fundingSummary,
  hashesEqual,
  intersectModels,
  parseModels,
  utcMonthStart,
} from "./ai-funded-metering-helpers.js";
import { evaluateFundedPriority, findConflictingActiveReservation, type FundedBillingMode } from "./ai-funded-priority-claims.js";
import { loadLockedFundingSources, reconcileExpiredPromotionalCredit } from "./ai-funded-reservation-sources.js";
import { previewRuntimeOperationBusy } from "./preview-runtime-admission.js";
import { isBoundedPreviewProvisioningClass } from "./preview-runtime-access.js";
import { enforceFreeOwnerDailyCap, getLiveFreeAiPolicy } from "./growth/free-ai-policy.js";
import {
  admitFreeDailySpend, assertFreeModel, grantFreeDailyAllowance, raiseEarlierFreeBudgetDefault, replaceRetiredFreeModelDefault, utcDayStart, type FreeAllowanceGrant, type FreeFundingConfig,
} from "./free-tier/funded-policy.js";
import { freeMetalMachine, isFreeMetalRuntime } from "./free-tier/free-runtime.js";

type AuthorizeOutcome =
  | { kind: "authorized"; response: FundedAiAuthorizationResponse }
  | { kind: "rejected"; reason: FundedAiPriorityReason };

export interface FundedAuthorizeDependencies {
  db: PlatformDB;
  now: () => Date;
  hashCredential(credential: string): string;
  reservationIdFactory(): string;
  reservationTtlMs: number;
  policyFreshnessMs: number;
  /** Read once at startup; free runtimes are refused funded work without a daily ceiling. */
  freeFunding?: FreeFundingConfig & { grantCreditInTransaction: FreeAllowanceGrant };
  /**
   * Called after a free runtime's admission was refused for its allowance (ENG-520 telemetry):
   * `insufficient_credit` or `budget_exceeded`, after the transaction rolled back. Must not throw.
   */
  onFreeAllowanceRefused?: (input: { ownerId: string; code: "insufficient_credit" | "budget_exceeded"; at: Date }) => void;
  /** Fixed server adapter only; never selected by an HTTP/body flag. Default legacy decoder is unchanged. */
  protocol?: { decode(input: unknown): { request: z.infer<typeof FundedAiAuthorizationRequestSchema>; tokenId: string; routeDigest: string } };
  verifyUpstream?: (input: {
    ownerId: string;
    modelId: string;
    selection: FundedAiUpstreamSelection;
  }) => Promise<boolean>;
}

export function createFundedAuthorize(deps: FundedAuthorizeDependencies) {
  return async function authorize(input: z.input<typeof FundedAiAuthorizationRequestSchema>): Promise<FundedAiAuthorizationResponse> {
    const decoded = deps.protocol?.decode(input);
    const request = decoded?.request ?? FundedAiAuthorizationRequestSchema.parse(input);
    const tokenId = decoded?.tokenId ?? FUNDED_TOKEN_PATTERN.exec(request.credential)?.[1];
    if (!tokenId) throw new AiFundedPolicyError("unauthorized");
    const checked = deps.now();
    const checkedAt = checked.toISOString();
    const payloadHash = createHash("sha256").update(JSON.stringify({
      tokenId, requestId: request.requestId,
      modelId: request.modelId, maxCostMicrousd: request.maxCostMicrousd,
      ...(request.billingMode ? { billingMode: request.billingMode } : {}),
      ...(request.billingPolicy ? { billingPolicy: request.billingPolicy } : {}),
      ...(request.jevPricingVersion ? { jevPricingVersion: request.jevPricingVersion } : {}),
      ...(decoded ? { qualifiedRouteDigest: decoded.routeDigest } : {}),
      ...(request.upstream ? { upstream: request.upstream } : {}),
      ...(request.upstreamSelection ? { upstreamSelection: request.upstreamSelection } : {}),
    })).digest("hex");
    await deps.db.ready;
    // Set once admission knows the runtime is free, for the allowance refusal report after rollback.
    let freeOwnerId: string | undefined;
    const reportFreeAllowanceRefusal = (error: unknown): never => {
      if (freeOwnerId && error instanceof AiFundedPolicyError
        && (error.code === "insufficient_credit" || error.code === "budget_exceeded")) {
        try {
          deps.onFreeAllowanceRefused?.({ ownerId: freeOwnerId, code: error.code, at: checked });
        } catch (hookError: unknown) {
          console.warn("[funded-ai] free allowance refusal hook failed:", hookError instanceof Error ? hookError.name : typeof hookError);
        }
      }
      throw error;
    };
    const outcome = await deps.db.transaction(async (trx): Promise<AuthorizeOutcome> => {
      const credential = await trx.executor.selectFrom("ai_runtime_credentials")
        .selectAll().where("token_id", "=", tokenId).executeTakeFirst();
      if (!credential || !hashesEqual(credential.token_hash, deps.hashCredential(request.credential))
        || credential.revoked_at !== null || Date.parse(credential.expires_at) <= checked.getTime()
        || credential.audience !== FUNDED_AI_AUDIENCE || credential.scope !== FUNDED_AI_SCOPE) {
        throw new AiFundedPolicyError("unauthorized");
      }
      // A free metal runtime (ENG-520 P7) may be granted its daily allowance below, and the grant
      // takes the exclusive deletion fence. Take it first here so the fence is never upgraded from
      // shared under the billing owner lock, which could deadlock two admissions for one owner.
      const freeBeforeLock = await isFreeMetalRuntime(trx.executor, credential.machine_id);
      const ownerFence = freeBeforeLock ? withAccountDeletionOwnerLock : withAccountDeletionFundingLock;
      await ownerFence(trx, credential.owner_id, async (_locked, admission) => {
        if (!admission.newWorkAllowed) throw new AiFundedPolicyError("access_disabled");
      });
      // Serialize admission across every runtime/replica for this owner. The
      // namespaced transaction lock is acquired before runtime and balance locks.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`funded-ai-owner:${credential.owner_id}`}, 0))`.execute(trx.executor);
      // Recovery acquires machine rows; take those before any runtime/balance
      // locks to match policy updates. Later validation rolls this back on refusal.
      // A receipt can commit while admission waits for this owner lock; recovery
      // must compare its chronology against the locked time, not the entry snapshot.
      if (request.billingPolicy === "postpaid") await cleanupOwnerCustomerCharges(trx.executor, credential.owner_id, deps.now().toISOString(), deps.now);
      await recoverTerminalOutcomes(trx.executor, credential.owner_id, deps.now());
      // Recovery can have no candidates after the customer charge was released.
      // Still lock the dispatch target before policy rows: policy updates hold
      // that machine first, and a later reservation INSERT needs its FK lock.
      const machine = await trx.executor.selectFrom("user_machines").select([
        "clerk_user_id", "runtime_slot", "runtime_token_epoch", "provisioning_class",
        "status", "activation_state", "deleted_at",
        // Reread under the billing owner lock, which every entitlement write takes: the plan may have
        // changed while admission waited for it.
        freeMetalMachine("user_machines.machine_id").as("free_metal"),
      ]).where("machine_id", "=", credential.machine_id).forNoKeyUpdate().executeTakeFirst();
      const free = machine?.free_metal === true;
      // A runtime that became free needs the exclusive fence taken above; the caller retries.
      if (free && !freeBeforeLock) throw new AiFundedPolicyError("busy");
      const freeFunding = free ? deps.freeFunding : undefined;
      if (free) freeOwnerId = credential.owner_id;
      if (free && !freeFunding) throw new AiFundedPolicyError("access_disabled");
      // A monthly allowance can lock the global policy. Take it before locking the runtime.
      const selectedUpstream = request.upstream ?? null;
      const globalQuery = trx.executor.selectFrom("ai_funded_global_policy").selectAll().where("policy_id", "=", "default");
      const global = await (freeFunding ? globalQuery.forUpdate()
        : selectedUpstream === "aws_bedrock" ? globalQuery.forShare() : globalQuery).executeTakeFirstOrThrow();
      const runtime = await trx.executor.selectFrom("ai_funded_runtime_policies")
        .selectAll().where("machine_id", "=", credential.machine_id).forUpdate().executeTakeFirst();
      const restriction = await trx.executor.selectFrom("ai_funded_credit_restrictions")
        .select(["debt_microusd", "frozen"]).where("machine_id", "=", credential.machine_id)
        .forUpdate().executeTakeFirst();
      if (!runtime || !machine || machine.clerk_user_id !== credential.owner_id
        || machine.runtime_slot !== credential.runtime_slot || machine.status !== "running"
        || machine.activation_state !== "authorized" || machine.deleted_at !== null
        || credential.runtime_token_epoch !== machine.runtime_token_epoch
        || runtime.owner_id !== credential.owner_id || runtime.runtime_slot !== credential.runtime_slot) {
        throw new AiFundedPolicyError("unauthorized");
      }
      if (!global.enabled || !runtime.enabled || restriction?.frozen === true
        || exactInteger(restriction?.debt_microusd ?? 0) > 0
        || (runtime.expires_at !== null && Date.parse(runtime.expires_at) <= checked.getTime())) {
        throw new AiFundedPolicyError("access_disabled");
      }
      // Runtimes registered under a retired free default model hold only that model.
      const runtimeModels = free
        ? await replaceRetiredFreeModelDefault(trx.executor, credential.machine_id,
          { allowedModelIds: runtime.allowed_model_ids, revision: runtime.revision,
            systemDefault: runtime.uses_free_model_default }, checkedAt)
        : { allowedModelIds: runtime.allowed_model_ids, revision: runtime.revision };
      const allowedModelIds = intersectModels(parseModels(global.allowed_model_ids), parseModels(runtimeModels.allowedModelIds));
      if (!allowedModelIds.includes(request.modelId)) throw new AiFundedPolicyError("model_not_allowed");
      if (free) assertFreeModel(request.modelId);
      if (selectedUpstream === "aws_bedrock" && (!request.upstreamSelection || !deps.verifyUpstream
        || !await deps.verifyUpstream({ ownerId: credential.owner_id, modelId: request.modelId,
          selection: request.upstreamSelection }))) {
        throw new AiFundedPolicyError("access_disabled");
      }

      const identity = {
        ownerId: credential.owner_id,
        machineId: credential.machine_id,
        runtimeSlot: credential.runtime_slot,
      };
      await reconcileExpiredPromotionalCredit(trx.executor, identity, checkedAt);
      // Runtimes registered before the daily allowance may still hold an earlier default budget.
      const runtimeBudget = free
        ? await raiseEarlierFreeBudgetDefault(trx.executor, identity.machineId,
          { budgetMicrousd: exactInteger(runtime.monthly_budget_microusd), revision: runtimeModels.revision,
            systemDefault: runtime.uses_free_model_default }, checkedAt)
        : { budgetMicrousd: exactInteger(runtime.monthly_budget_microusd), revision: runtime.revision };
      const freeAiPolicy = freeFunding ? await getLiveFreeAiPolicy(trx.executor, identity.ownerId) : null;
      if (freeFunding && freeAiPolicy) {
        const allowanceAt = freeAiPolicy.starterCampaignId ? deps.now() : checked;
        await grantFreeDailyAllowance(trx, identity, allowanceAt, freeFunding.grantCreditInTransaction, freeAiPolicy);
      }
      const balance = await trx.executor.updateTable("ai_funded_runtime_balances").set({
        ...advanceMonthWindow(utcMonthStart(checked)),
        updated_at: checkedAt,
      }).where("machine_id", "=", identity.machineId).where("owner_id", "=", identity.ownerId)
        .where("runtime_slot", "=", identity.runtimeSlot).returningAll().executeTakeFirst();
      if (!balance) throw new AiFundedPolicyError("access_disabled");
      // The window this hold is counted in. It can be newer than this request's clock.
      const periodStart = balance.month_period_start;

      const existing = await trx.executor.selectFrom("ai_funded_usage_reservations")
        .select(["payload_hash", "authorization_response", "terminal_outcome", "execution_admission_release", "charge_waiver", "customer_charge_release"])
        .where("token_id", "=", credential.token_id).where("request_id", "=", request.requestId)
        .executeTakeFirst();
      if (existing) {
        if (existing.terminal_outcome !== null || existing.execution_admission_release !== null || existing.charge_waiver !== null || existing.customer_charge_release !== null) throw new AiFundedPolicyError("reservation_closed");
        if (existing.payload_hash !== payloadHash) throw new AiFundedPolicyError("idempotency_conflict");
        return { kind: "authorized", response: FundedAiAuthorizationResponseSchema.parse(JSON.parse(existing.authorization_response)) };
      }

      if (machine.provisioning_class !== "customer" && !isBoundedPreviewProvisioningClass(machine.provisioning_class)) {
        throw new AiFundedPolicyError("access_disabled");
      }
      // A free runtime is never charged after the fact: it pays from a prepaid usage hold.
      if (free && request.billingPolicy === "postpaid") throw new AiFundedPolicyError("access_disabled");

      const billingMode: FundedBillingMode = request.billingMode === "usage" ? "usage" : "hold";
      const monthlyBudget = runtimeBudget.budgetMicrousd;
      // Upper bounds ignore active holds, which may still be released. A request that
      // cannot fit even then fails now and never takes a priority place.
      const sourcesAt = await loadLockedFundingSources(trx.executor, identity, balance, checkedAt);
      const initialSources = sourcesAt(checkedAt);
      const creditCeiling = Math.min(initialSources.ceilingMicrousd,
        exactInteger(balance.credit_balance_microusd) - exactInteger(balance.funding_shortfall_microusd));
      const budgetCeiling = monthlyBudget - exactInteger(balance.month_spent_microusd);
      const ceilingHold = billingMode === "usage" ? 1 : request.maxCostMicrousd;
      if (ceilingHold > budgetCeiling) throw new AiFundedPolicyError("budget_exceeded");
      if (ceilingHold > creditCeiling) throw new AiFundedPolicyError("insufficient_credit");

      if (request.billingPolicy === "postpaid") {
        const availableCredit = Math.min(initialSources.availableMicrousd,
          exactInteger(balance.credit_balance_microusd) - exactInteger(balance.reserved_microusd)
            - exactInteger(balance.funding_shortfall_microusd));
        const availableBudget = monthlyBudget - exactInteger(balance.month_spent_microusd)
          - exactInteger(balance.month_reserved_microusd);
        if (availableCredit <= 0) throw new AiFundedPolicyError("insufficient_credit");
        if (availableBudget <= 0) throw new AiFundedPolicyError("budget_exceeded");
      }

      const priority = await evaluateFundedPriority(trx.executor, {
        ownerId: credential.owner_id,
        machineId: credential.machine_id,
        runtimeSlot: credential.runtime_slot,
        claimKey: request.claimKey ?? "",
        requestClass: credential.request_class,
        billingMode,
        checked,
      });
      // A priority rejection may have written a claim; return it so the claim commits.
      if (priority.kind === "rejected") return { kind: "rejected", reason: priority.reason };
      // Interactive priority already checked this same slot under the owner
      // lock. Background priority checks only whether another turn is waiting.
      if (credential.request_class === "background"
        && await findConflictingActiveReservation(trx.executor, credential.owner_id, billingMode, checked)) {
        // A capacity refusal before any reservation: the reason tells callers it is safe to retry.
        throw new AiFundedPolicyError("rate_limited", "slot_busy");
      }
      if (isBoundedPreviewProvisioningClass(machine.provisioning_class)) {
        const previewBusy = await previewRuntimeOperationBusy(
          trx.executor,
          identity,
          new Date(checked.getTime() - 2 * 60_000).toISOString(),
        );
        if (previewBusy) throw new AiFundedPolicyError("rate_limited", "slot_busy");
        const allocation = await trx.executor.updateTable("preview_runtime_allocations").set({
          ai_requests_used: sql<number>`ai_requests_used + 1`,
          updated_at: checkedAt,
        }).where("machine_id", "=", credential.machine_id)
          .where("owner_id", "=", credential.owner_id)
          .where("runtime_slot", "=", credential.runtime_slot)
          .where("runtime_token_epoch", "=", machine.runtime_token_epoch)
          .where("expires_at", ">", checkedAt)
          .whereRef("ai_requests_used", "<", "ai_request_limit")
          .where("max_concurrency", "=", 1)
          .returning("machine_id").executeTakeFirst();
        if (!allocation) throw new AiFundedPolicyError("access_disabled");
      }
      const reservedAt = freeFunding
        ? await admitFreeDailySpend(trx.executor, freeFunding, request.maxCostMicrousd, deps.now)
        : deps.now();
      // Retry if the free spend lock wait crossed midnight: the hold would draw on the day's
      // allowance that just expired, and the month window may have moved too. Paid reservations
      // use the window returned by the balance update.
      if (free && (utcDayStart(reservedAt) !== utcDayStart(checked) || utcMonthStart(reservedAt) !== periodStart)) {
        throw new AiFundedPolicyError("busy");
      }
      const reservedAtIso = reservedAt.toISOString();
      const postpaid = request.billingPolicy === "postpaid";
      const sourceAvailability = sourcesAt(reservedAtIso);
      if (postpaid && sourceAvailability.availableMicrousd <= 0) throw new AiFundedPolicyError("insufficient_credit");
      let holdMicrousd = postpaid ? 0 : request.maxCostMicrousd;
      if (billingMode === "usage" && !postpaid) {
        const credit = Math.min(sourceAvailability.availableMicrousd,
          exactInteger(balance.credit_balance_microusd) - exactInteger(balance.reserved_microusd)
            - exactInteger(balance.funding_shortfall_microusd));
        const budget = monthlyBudget - exactInteger(balance.month_spent_microusd)
          - exactInteger(balance.month_reserved_microusd);
        if (credit <= 0) throw new AiFundedPolicyError("insufficient_credit");
        if (budget <= 0) throw new AiFundedPolicyError("budget_exceeded");
        holdMicrousd = Math.min(holdMicrousd, credit, budget);
      }
      if (holdMicrousd > sourceAvailability.availableMicrousd) throw new AiFundedPolicyError("insufficient_credit");
      const reserved = await trx.executor.updateTable("ai_funded_runtime_balances").set({
        reserved_microusd: sql<number>`reserved_microusd + ${holdMicrousd}`,
        month_reserved_microusd: sql<number>`month_reserved_microusd + ${holdMicrousd}`,
        updated_at: reservedAtIso,
      }).where("machine_id", "=", identity.machineId)
        .where(sql<boolean>`reserved_microusd <= ${Number.MAX_SAFE_INTEGER - holdMicrousd}`)
        .where(sql<boolean>`credit_balance_microusd - reserved_microusd - funding_shortfall_microusd >= ${holdMicrousd}`)
        .where(sql<boolean>`${monthlyBudget} - month_spent_microusd - month_reserved_microusd >= ${holdMicrousd}`)
        .returning([
          "credit_balance_microusd", "promotional_balance_microusd", "addon_balance_microusd",
          "reserved_microusd", "funding_shortfall_microusd", "month_period_start",
          "month_spent_microusd", "month_reserved_microusd",
        ])
        .executeTakeFirst();
      if (!reserved) {
        const balance = await trx.executor.selectFrom("ai_funded_runtime_balances")
          .selectAll().where("machine_id", "=", identity.machineId).executeTakeFirstOrThrow();
        const availableBudget = monthlyBudget - exactInteger(balance.month_spent_microusd)
          - exactInteger(balance.month_reserved_microusd);
        if (request.maxCostMicrousd > availableBudget) throw new AiFundedPolicyError("budget_exceeded");
        throw new AiFundedPolicyError("insufficient_credit");
      }
      const remainingBalance = exactInteger(reserved.credit_balance_microusd)
        - exactInteger(reserved.reserved_microusd)
        - exactInteger(reserved.funding_shortfall_microusd);
      const remainingBudget = monthlyBudget - exactInteger(reserved.month_spent_microusd)
        - exactInteger(reserved.month_reserved_microusd);
      // The balance update changes aggregate holds. The underlying grants and
      // existing source allocations remain locked until the new hold is inserted.
      const fundingSources = sourceAvailability.allocate(holdMicrousd);
      if (freeAiPolicy) await enforceFreeOwnerDailyCap(trx.executor, {
        ownerId: identity.ownerId, promotionalMicrousd: fundingSources.promotionalReservedMicrousd,
        addonBalanceMicrousd: exactInteger(reserved.addon_balance_microusd), at: reservedAt,
        dailyOwnerCapMicrousd: freeAiPolicy.dailyOwnerCapMicrousd,
      });

      const reservationId = FundedReferenceSchema.parse(deps.reservationIdFactory());
      const expiresAt = new Date(reservedAt.getTime() + deps.reservationTtlMs).toISOString();
      const response = FundedAiAuthorizationResponseSchema.parse({
        contractVersion: 1,
        authorized: true,
        identity: {
          tokenId: credential.token_id,
          ...identity,
          audience: FUNDED_AI_AUDIENCE,
          scope: FUNDED_AI_SCOPE,
          expiresAt: credential.expires_at,
        },
        policy: {
          enabled: true,
          globalRevision: global.revision,
          runtimeRevision: runtimeBudget.revision,
          allowedModelIds,
          monthlyBudgetMicrousd: monthlyBudget,
          checkedAt,
          staleAfter: new Date(checked.getTime() + deps.policyFreshnessMs).toISOString(),
        },
        funding: fundingSummary(reserved, monthlyBudget, reservedAtIso),
        reservation: {
          reservationId,
          requestId: request.requestId,
          modelId: request.modelId,
          reservedMicrousd: holdMicrousd,
          ...(request.billingMode ? { billingMode: request.billingMode, maxCostMicrousd: request.maxCostMicrousd } : {}),
          ...(request.billingPolicy ? { billingPolicy: request.billingPolicy } : {}),
          ...(request.jevPricingVersion ? { jevPricingVersion: request.jevPricingVersion } : {}),
          remainingBalanceMicrousd: remainingBalance,
          remainingBudgetMicrousd: remainingBudget,
          periodStart,
          expiresAt,
          status: "reserved",
          ...(selectedUpstream ? { upstream: selectedUpstream } : {}),
          ...(request.upstreamSelection?.bedrockRouteFingerprint
            ? { bedrockRouteFingerprint: request.upstreamSelection.bedrockRouteFingerprint } : {}),
        },
      });
      await trx.executor.insertInto("ai_funded_usage_reservations").values({
        reservation_id: reservationId,
        request_id: request.requestId,
        payload_hash: payloadHash,
        authorization_response: JSON.stringify(response),
        settlement_response: null,
        finalization_mode: null,
        start_response: null,
        release_response: null,
        release_reason: null,
        manual_review_evidence_ref: null,
        manual_review_actor: null,
        manual_reviewed_at: null,
        token_id: credential.token_id,
        ...{
          owner_id: identity.ownerId,
          machine_id: identity.machineId,
          runtime_slot: identity.runtimeSlot,
        },
        model_id: request.modelId,
        reserved_microusd: holdMicrousd,
        promotional_reserved_microusd: fundingSources.promotionalReservedMicrousd,
        addon_reserved_microusd: fundingSources.addonReservedMicrousd,
        actual_microusd: null,
        selected_upstream: selectedUpstream,
        resolved_model: null,
        pricing_version: null,
        period_start: periodStart,
        status: "reserved",
        free_funded: free,
        created_at: reservedAtIso,
        started_at: null,
        expires_at: expiresAt,
        settled_at: null,
        released_at: null,
      }).execute();
      if (fundingSources.grantAllocations.length > 0) {
        await trx.executor.insertInto("ai_funded_reservation_promotional_allocations").values(
          fundingSources.grantAllocations.map((allocation) => ({
            reservation_id: reservationId,
            grant_entry_id: allocation.grantEntryId,
            amount_microusd: allocation.amountMicrousd,
            created_at: reservedAtIso,
          })),
        ).execute();
      }
      return { kind: "authorized", response };
    }).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "23505"
        && "constraint" in error && error.constraint === "idx_ai_funded_usage_active_owner") {
        throw new AiFundedPolicyError("rate_limited", "slot_busy");
      }
      throw error;
    }).catch(reportFreeAllowanceRefusal);
    if (outcome.kind === "rejected") throw new AiFundedPolicyError("rate_limited", outcome.reason);
    return outcome.response;
  }
}
