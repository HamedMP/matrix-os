import { expect, it } from 'vitest';
import { Hono } from 'hono';
import { registerGrowth } from '../../../packages/gateway/src/growth/register.js';
import { markAuthContextReady, setPlatformVerifiedPrincipal } from '../../../packages/gateway/src/request-principal.js';
import { createCollaborationTestDatabase } from '../collaboration-test-support.js';
import { createGrowthPlatformClient, type GrowthPlatformClient } from '../../../packages/gateway/src/growth/platform-client.js';
import { insertUserMachine } from '../../../packages/platform/src/db.js';
import { buildPlatformRuntimeVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { createMilestoneRuntimeRoutes } from '../../../packages/platform/src/growth/milestone-runtime-routes.js';
import { recordMilestone } from '../../../packages/platform/src/growth/milestone-repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../../platform/platform-db-test-helper.js';

async function milestoneApp(env: NodeJS.ProcessEnv, platform: GrowthPlatformClient) {
  const { db, destroy } = await createCollaborationTestDatabase();
  const app = new Hono();
  app.use('*', async (c, next) => {
    markAuthContextReady(c);
    const user = c.req.header('x-test-user');
    if (user) setPlatformVerifiedPrincipal(c, user);
    await next();
  });
  const growth = await registerGrowth({ app, db, env: { MATRIX_FLAGS: 'all', ...env }, platform });
  return {
    read: (user?: string) => app.request('/api/growth/milestones', user ? { headers: { 'x-test-user': user } } : {}),
    close: async () => { await growth.close(); await destroy(); },
  };
}

it('reads durable owner activation on a replacement computer with an empty outbox', async () => {
  const { db } = await createTestPlatformDb();
  const ownerId = 'user_owner';
  const secret = 'milestone-test-platform-secret-32-bytes';
  const at = new Date('2026-12-08T09:00:00Z');
  const runtime = createMilestoneRuntimeRoutes({ db, platformSecret: secret, gates: { umbrellaOn: true, enabled: async () => true } });
  const token = buildPlatformRuntimeVerificationToken({ handle: 'replacement', machineId: 'm-replacement', runtimeSlot: 'primary' }, secret, 1);
  const platform = createGrowthPlatformClient({
    base: 'http://platform.test/internal/growth/runtimes/replacement/', token,
    fetchImpl: async (url, init) => runtime.request(new Request(url, init)),
  });
  const gateway = await milestoneApp({ MATRIX_CLERK_USER_ID: ownerId }, platform);
  try {
    await insertUserMachine(db, { machineId: 'm-replacement', clerkUserId: ownerId, handle: 'replacement',
      status: 'running', imageVersion: 'b1', provisionedAt: at.toISOString(), activationState: 'authorized' });
    await recordMilestone(db, { clerkUserId: ownerId, milestone: 'agent_task_completed', at, durationSeconds: 42 });
    await recordMilestone(db, { clerkUserId: 'user_other', milestone: 'chats_imported', at });
    const response = await gateway.read(ownerId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      milestones: expect.arrayContaining([
        { milestone: 'agent_task_completed', firstAt: at.toISOString(), count: 1, firstDurationSeconds: 42 },
        { milestone: 'activated', firstAt: at.toISOString(), count: 1, firstDurationSeconds: 42 },
      ].map((item) => expect.objectContaining(item))),
      recentConfirmations: [],
      pending: 0,
    });
    expect((await gateway.read('user_other')).status).toBe(403);
  } finally {
    await gateway.close();
    await destroyTestPlatformDb(db);
  }
});
