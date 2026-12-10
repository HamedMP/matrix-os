import {
  AccountPoolSchema,
  PoolCandidateSchema,
  PoolLimitResetReceiptSchema,
  type PoolLimitResetReceipt,
  MEMBER_LIMIT_PREFERENCE,
  MID_TASK_SWITCH_PREFERENCE,
  RUN_POLICY_MEDIA_TYPE,
  type AccountPool,
  type AccountPoolUpdate,
  type PoolCandidate,
  type PoolHarness,
} from "@matrix-os/contracts/ai-accounts";
import { z } from "zod/v4";

/**
 * swarm-stub: @matrix-os/client `accountPool.*` from WS-2 (domain ops
 * requested in requests/ws15-ops-lifecycle.md). Shaped like those ops.
 */
export class PoolConflictError extends Error {
  constructor() { super("revision_conflict"); this.name = "PoolConflictError"; }
}

export interface AccountPoolClient {
  get(harness: PoolHarness, signal?: AbortSignal): Promise<AccountPool>;
  update(update: AccountPoolUpdate): Promise<AccountPool>;
  resetLimit?(memberId: string, observationId: string): Promise<PoolLimitResetReceipt>;
  remove(memberId: string): Promise<void>;
  candidates(harness: PoolHarness, signal?: AbortSignal): Promise<PoolCandidate[]>;
}

/** Prefer for policy reads and writes: member limits plus the 5.5 mid-task consent (WS-15 9eafd9b992). */
export const POOL_POLICY_PREFER = `${MEMBER_LIMIT_PREFERENCE}, ${MID_TASK_SWITCH_PREFERENCE}`;

type Fetcher = (path: string, init: RequestInit) => Promise<Response>;
const CandidatesSchema = z.object({ candidates: z.array(PoolCandidateSchema).max(16) });

async function json(res: Response): Promise<unknown> {
  if (res.status === 409) {
    const body = await res.json().catch((error: unknown) => {
      console.warn("[ai-accounts] could not parse pool conflict", error instanceof Error ? error.name : typeof error);
      return null;
    }) as { error?: string } | null;
    if (body?.error === "revision_conflict") throw new PoolConflictError();
  }
  if (!res.ok) throw new Error(`pool_request_failed_${res.status}`);
  return res.json();
}

export function createAccountPoolClient(fetcher: Fetcher): AccountPoolClient {
  const timeout = (signal?: AbortSignal) => AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(10_000)]);
  return {
    async get(harness, signal) {
      return AccountPoolSchema.parse(await json(await fetcher(`/api/ai/accounts/pool?harness=${harness}`, {
        headers: { accept: RUN_POLICY_MEDIA_TYPE, prefer: POOL_POLICY_PREFER }, signal: timeout(signal),
      })));
    },
    async update(update) {
      return AccountPoolSchema.parse(await json(await fetcher("/api/ai/accounts/pool", {
        method: "PUT", headers: { "content-type": "application/json", accept: RUN_POLICY_MEDIA_TYPE, prefer: POOL_POLICY_PREFER }, body: JSON.stringify(update), signal: timeout(),
      })));
    },
    async resetLimit(memberId, observationId) {
      return PoolLimitResetReceiptSchema.parse(await json(await fetcher(`/api/ai/accounts/pool/${encodeURIComponent(memberId)}/reset-limit`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ observationId }), signal: timeout(),
      })));
    },
    async remove(memberId) {
      const res = await fetcher(`/api/ai/accounts/pool/${encodeURIComponent(memberId)}`, { method: "DELETE", signal: timeout() });
      if (!res.ok && res.status !== 404) throw new Error(`pool_request_failed_${res.status}`);
    },
    async candidates(harness, signal) {
      return CandidatesSchema.parse(await json(await fetcher(`/api/ai/accounts/pool/candidates?harness=${harness}`, { signal: timeout(signal) }))).candidates;
    },
  };
}
