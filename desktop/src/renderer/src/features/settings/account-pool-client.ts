import { AccountPoolSchema, PoolCandidateSchema, PoolLimitResetReceiptSchema, MEMBER_LIMIT_PREFERENCE, RUN_POLICY_MEDIA_TYPE } from "@matrix-os/contracts/ai-accounts";
import { PoolConflictError, type AccountPoolClient } from "@matrix-os/ui/ai-accounts";
import { z } from "zod/v4";
import { AppError } from "../../../../shared/app-error";
import type { ApiClient } from "../../lib/api";

const CandidatesSchema = z.object({ candidates: z.array(PoolCandidateSchema).max(16) });

/** Electron Desktop transport for the account pool (swarm-stub for WS-2 `accountPool.*`). */
export function createDesktopAccountPoolClient(api: ApiClient): AccountPoolClient {
  const options = { timeoutMs: 10_000, cache: "no-store" as const };
  const policyOptions = { ...options, headers: { accept: RUN_POLICY_MEDIA_TYPE, prefer: MEMBER_LIMIT_PREFERENCE } };
  const conflict = (error: unknown): never => {
    if (error instanceof AppError && error.httpStatus === 409) throw new PoolConflictError();
    throw error;
  };
  return {
    async get(harness, signal) {
      return AccountPoolSchema.parse(await api.get(`/api/ai/accounts/pool?harness=${harness}`, { ...policyOptions, ...(signal ? { signal } : {}) }));
    },
    async update(update) {
      return AccountPoolSchema.parse(await api.put("/api/ai/accounts/pool", update, policyOptions).catch(conflict));
    },
    async resetLimit(memberId, observationId) {
      return PoolLimitResetReceiptSchema.parse(await api.post(`/api/ai/accounts/pool/${encodeURIComponent(memberId)}/reset-limit`, { observationId }, options));
    },
    async remove(memberId) {
      await api.delete(`/api/ai/accounts/pool/${encodeURIComponent(memberId)}`, undefined, options);
    },
    async candidates(harness, signal) {
      return CandidatesSchema.parse(await api.get(`/api/ai/accounts/pool/candidates?harness=${harness}`, { ...options, ...(signal ? { signal } : {}) })).candidates;
    },
  };
}
