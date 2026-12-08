import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { createRuntimeStateRoutes } from '../../../packages/platform/src/growth/runtime-state-routes.js';
import { recordMilestone } from '../../../packages/platform/src/growth/milestone-repository.js';
import { buildPlatformRuntimeVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { admitFreeOwners } from './growth-test-db.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/** 81.4 eligibility from the platform (spec 2793 R-FR-1, R-FR-5). Faults: a paid owner offered the card; another machine reading this owner's state. */
const SECRET = 's'.repeat(40);
const T0 = new Date('2026-12-08T09:00:00.000Z');

describe('runtime growth state', () => {
  let db: PlatformDB;
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await insertUserMachine(db, { machineId: 'm-free', clerkUserId: 'user_free0', handle: 'free0', status: 'running', imageVersion: 'b1',
      provisionedAt: T0.toISOString(), activationState: 'authorized' });
    await insertUserMachine(db, { machineId: 'm-paid', clerkUserId: 'user_paid', handle: 'paid', status: 'running', imageVersion: 'b1',
      provisionedAt: T0.toISOString(), activationState: 'authorized' });
    await admitFreeOwners(db, 1, T0);
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  const app = () => createRuntimeStateRoutes({ db, platformSecret: SECRET, gates: { umbrellaOn: true, enabled: async () => true } });
  const get = (handle: string, machineId: string) => app().request(`/internal/growth/runtimes/${handle}/state`, {
    headers: { authorization: `Bearer ${buildPlatformRuntimeVerificationToken({ handle, machineId, runtimeSlot: 'primary' }, SECRET, 1)}` },
  });

  it('answers free and activation for the bearer’s own machine only', async () => {
    expect(await (await get('free0', 'm-free')).json()).toEqual({ free: true, activated: false });
    expect(await (await get('paid', 'm-paid')).json()).toEqual({ free: false, activated: false });
    await recordMilestone(db, { clerkUserId: 'user_free0', milestone: 'agent_task_completed', at: T0 });
    expect(await (await get('free0', 'm-free')).json()).toEqual({ free: true, activated: true });
    expect((await get('free0', 'm-paid')).status).toBe(401);
  });
});
