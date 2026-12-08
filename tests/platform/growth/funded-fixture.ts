import { MANAGED_WORKERS_AI_MODEL_IDS } from '@matrix-os/contracts';
import { createAiFundedPolicyRepository } from '../../../packages/platform/src/ai-funded-policy-repository.js';
import { initializeCustomerFundedStarterPolicy } from '../../../packages/platform/src/customer-funded-starter-policy.js';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { FREE_MANAGED_MODEL_ID } from '../../../packages/platform/src/free-tier/funded-policy.js';
import { insertFreeMetalRuntime } from '../free-funded-test-helper.js';

/** Funded runtimes for growth campaign tests (the fixture of tests/platform/free-funded-policy.test.ts). */
const MODELS = ['anthropic/claude-sonnet-5', ...MANAGED_WORKERS_AI_MODEL_IDS];
const ENV = {
  MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: 'true', MATRIX_FUNDED_AI_RUNTIME_ENABLED: 'true',
  AI_FUNDED_CREDENTIAL_HASH_SECRET: 'h'.repeat(32),
};
export const USD = 1_000_000;
let sequence = 0;

export async function enableGlobalPolicy(db: PlatformDB): Promise<void> {
  await db.executor.updateTable('ai_funded_global_policy')
    .set({ enabled: true, allowed_model_ids: JSON.stringify(MODELS), revision: 1 })
    .where('policy_id', '=', 'default').execute();
}

export async function addRuntime(db: PlatformDB, owner: string, kind: 'free' | 'customer', at: Date, machineSuffix = '') {
  const machineId = `${owner}-m${machineSuffix}`;
  const handle = `${owner.replace('user_', '').toLowerCase().replace(/[^a-z0-9]/g, '')}${machineSuffix}`.slice(0, 60) || 'h';
  if (kind === 'free') {
    await insertFreeMetalRuntime(db, { machineId, clerkUserId: owner, handle, at });
  } else {
    await insertUserMachine(db, {
      machineId, clerkUserId: owner, handle, status: 'running', imageVersion: 'b1',
      provisionedAt: at.toISOString(), activationState: 'authorized', ...(machineSuffix ? { runtimeSlot: `slot${machineSuffix}` } : {}),
    });
  }
  await db.transaction((trx) => initializeCustomerFundedStarterPolicy(trx, machineId, { now: at.toISOString(), env: ENV }));
  return { ownerId: owner, machineId, runtimeSlot: machineSuffix && kind === 'customer' ? `slot${machineSuffix}` : 'primary' };
}

export function fundedHarness(db: PlatformDB, clock: { now: Date }, dailyFundedSpendMicrousd = 1_000 * USD) {
  const repo = createAiFundedPolicyRepository({
    db, credentialHashSecret: 'h'.repeat(32), now: () => clock.now, freeFunding: { dailyFundedSpendMicrousd },
  });
  return {
    repo,
    async credential(identity: { ownerId: string; machineId: string; runtimeSlot: string }) {
      return (await repo.issueRuntimeCredential(identity)).credential;
    },
    authorize(credential: { token: string }, maxCostMicrousd: number, modelId = FREE_MANAGED_MODEL_ID) {
      sequence += 1;
      return repo.authorize({ credential: credential.token, requestId: `request_g${sequence}`, modelId, maxCostMicrousd });
    },
    async spend(credential: { token: string; tokenId: string }, amount: number) {
      const authorized = await this.authorize(credential, amount);
      const ids = { reservationId: authorized.reservation.reservationId, tokenId: credential.tokenId };
      await repo.startReservation(ids);
      await repo.settleReservation({ ...ids, actualCostMicrousd: amount });
    },
  };
}
