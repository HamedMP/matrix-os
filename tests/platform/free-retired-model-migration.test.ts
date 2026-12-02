import { MANAGED_WORKERS_AI_MODEL_IDS, RETIRED_FREE_MANAGED_MODEL_IDS, retiredManagedWorkersAiModel } from '@matrix-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAiFundedPolicyRepository } from '../../packages/platform/src/ai-funded-policy-repository.js';
import { initializeCustomerFundedStarterPolicy } from '../../packages/platform/src/customer-funded-starter-policy.js';
import { migratePlatformSchema } from '../../packages/platform/src/database/migrate.js';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { FREE_MANAGED_MODEL_ID } from '../../packages/platform/src/free-tier/funded-policy.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { insertFreeMetalRuntime } from './free-funded-test-helper.js';

/**
 * ENG-520: free metal runtimes registered while the free default was GLM 5.3
 * Flash keep only that model, which Cloudflare stopped serving and the Gateway
 * catalog retired, so their Matrix AI never becomes ready and no funded
 * credential is issued. Faults detected: the free default pointing at a
 * retired model, an existing free policy left on the retired model after the
 * platform migrates, and an operator-set or paid policy rewritten by that heal.
 */

const AT = '2026-11-30T21:00:00.000Z';
const ENV = {
  MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: 'true', MATRIX_FUNDED_AI_RUNTIME_ENABLED: 'true',
  AI_FUNDED_CREDENTIAL_HASH_SECRET: 'h'.repeat(32),
};
const RETIRED = RETIRED_FREE_MANAGED_MODEL_IDS[0];

describe('free runtime retired model default', () => {
  let db: PlatformDB;
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await db.executor.updateTable('ai_funded_global_policy')
      .set({ enabled: true, allowed_model_ids: JSON.stringify(['anthropic/claude-sonnet-5', ...MANAGED_WORKERS_AI_MODEL_IDS]), revision: 1 })
      .where('policy_id', '=', 'default').execute();
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  async function freeRuntimeOnRetiredDefault(machineId: string) {
    await insertFreeMetalRuntime(db, { machineId, clerkUserId: `user_${machineId}`, handle: machineId, at: new Date(AT) });
    await db.transaction(trx => initializeCustomerFundedStarterPolicy(trx, machineId, { now: AT, env: ENV }));
    // The policy a free runtime registered before this fix holds in production.
    await db.executor.updateTable('ai_funded_runtime_policies')
      .set({ allowed_model_ids: JSON.stringify([RETIRED]) }).where('machine_id', '=', machineId).execute();
    return { ownerId: `user_${machineId}`, machineId, runtimeSlot: 'primary' };
  }

  it('entitles free runtimes to a model the catalog still serves', () => {
    expect(retiredManagedWorkersAiModel(FREE_MANAGED_MODEL_ID)).toBeUndefined();
    expect(RETIRED_FREE_MANAGED_MODEL_IDS).not.toContain(FREE_MANAGED_MODEL_ID);
  });

  it('moves an existing free default policy off the retired model when the platform migrates', async () => {
    const identity = await freeRuntimeOnRetiredDefault('free-1');
    const before = await db.executor.selectFrom('ai_funded_runtime_policies').select('revision')
      .where('machine_id', '=', 'free-1').executeTakeFirstOrThrow();
    await migratePlatformSchema(db.kysely);
    await migratePlatformSchema(db.kysely);
    const policy = await db.executor.selectFrom('ai_funded_runtime_policies')
      .select(['allowed_model_ids', 'revision', 'uses_free_model_default'])
      .where('machine_id', '=', 'free-1').executeTakeFirstOrThrow();
    expect(JSON.parse(policy.allowed_model_ids)).toEqual([FREE_MANAGED_MODEL_ID]);
    expect(policy).toMatchObject({ revision: before.revision + 1, uses_free_model_default: true });
    const repo = createAiFundedPolicyRepository({ db, credentialHashSecret: 'h'.repeat(32), now: () => new Date(AT) });
    await expect(repo.issueRuntimeCredential(identity))
      .resolves.toMatchObject({ policy: { allowedModelIds: [FREE_MANAGED_MODEL_ID] } });
  });

  it('repairs a retired default written after the migration on registration and the first funding read', async () => {
    // An old platform revision still serving traffic during rollout writes the retired default after generation 37 ran.
    await migratePlatformSchema(db.kysely);
    await freeRuntimeOnRetiredDefault('free-3');
    await db.transaction(trx => initializeCustomerFundedStarterPolicy(trx, 'free-3', { now: AT, env: ENV }));
    const models = async () => JSON.parse((await db.executor.selectFrom('ai_funded_runtime_policies').select('allowed_model_ids')
      .where('machine_id', '=', 'free-3').executeTakeFirstOrThrow()).allowed_model_ids) as string[];
    expect(await models()).toEqual([FREE_MANAGED_MODEL_ID]);

    const identity = await freeRuntimeOnRetiredDefault('free-4');
    const repo = createAiFundedPolicyRepository({ db, credentialHashSecret: 'h'.repeat(32), now: () => new Date(AT),
      freeFunding: { dailyFundedSpendMicrousd: 100_000_000 } });
    const summary = await repo.getRuntimeFundingSummary(identity, {});
    expect(summary.policy.allowedModelIds).toEqual([FREE_MANAGED_MODEL_ID]);
    await expect(repo.issueRuntimeCredential(identity))
      .resolves.toMatchObject({ policy: { allowedModelIds: [FREE_MANAGED_MODEL_ID] } });
  });

  it('leaves operator-set and paid policies untouched', async () => {
    await freeRuntimeOnRetiredDefault('free-2');
    await db.executor.updateTable('ai_funded_runtime_policies').set({ uses_free_model_default: false })
      .where('machine_id', '=', 'free-2').execute();
    await insertUserMachine(db, { machineId: 'paid-1', clerkUserId: 'user_paid', handle: 'paid1', status: 'running',
      imageVersion: 'b1', provisionedAt: AT, activationState: 'authorized' });
    await db.transaction(trx => initializeCustomerFundedStarterPolicy(trx, 'paid-1', { now: AT, env: ENV }));
    const read = () => db.executor.selectFrom('ai_funded_runtime_policies').select(['machine_id', 'allowed_model_ids', 'revision'])
      .orderBy('machine_id').execute();
    const before = await read();
    await migratePlatformSchema(db.kysely);
    expect(await read()).toEqual(before);
  });
});
