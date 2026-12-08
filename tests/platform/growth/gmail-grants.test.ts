import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { insertUserMachine, updateUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { PLATFORM_FEATURE_FLAGS, type ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';
import { getFreeRegion } from '../../../packages/platform/src/growth/regions-repository.js';
import { registerGrowthRoutes } from '../../../packages/platform/src/growth/register.js';
import { buildPlatformRuntimeVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from '../free-tier-postgres-helper.js';
import { createTestPlatformDb } from '../platform-db-test-helper.js';

const SECRET = 'gmail-grant-runtime-test-secret-0000';

async function appFor(db: PlatformDB, enabled: boolean, pilotOwner?: string): Promise<Hono> {
  const app = new Hono();
  const flags: ServerFeatureFlags = {
    configured: true,
    evaluate: async flag => flag === PLATFORM_FEATURE_FLAGS.gmailPublicAccess && enabled,
    onFlagChange: () => () => undefined,
    shutdown: async () => undefined,
  };
  registerGrowthRoutes(app, {
    db, flags, resolveUserId: async () => null,
    env: { PLATFORM_SECRET: SECRET, NODE_ENV: 'production', MATRIX_FLAGS: 'all',
      ...(pilotOwner ? { MATRIX_PILOT_ACCESS_ENABLED: 'true', MATRIX_PILOT_ALLOWED_CLERK_IDS: pilotOwner } : {}) },
  });
  // Let the composition's region seed finish before a test can close the pool.
  await getFreeRegion(db, 'eu-de');
  return app;
}

async function addComputer(db: PlatformDB, id: string, runtimeSlot = 'primary') {
  const machine = { machineId: `gmail-${id}-${runtimeSlot}`, handle: `gmail-${id}`, runtimeSlot };
  const owner = `user_${id}`;
  await insertUserMachine(db, {
    ...machine, clerkUserId: owner, status: 'running', imageVersion: 'b1',
    provisionedAt: '2026-12-08T09:00:00Z', activationState: 'authorized',
  });
  return { ...machine, owner, token: buildPlatformRuntimeVerificationToken(machine, SECRET, 1) };
}

type Computer = Awaited<ReturnType<typeof addComputer>>;
function grant(app: Hono, computer: Computer, options: { release?: boolean; token?: string; omitSlot?: boolean } = {}) {
  const path = `/internal/growth/runtimes/${computer.handle}/gmail-grant`;
  const slot = options.omitSlot ? '' : `?runtimeSlot=${computer.runtimeSlot}`;
  return app.request(`${path}${options.release ? '/release' : ''}${slot}`, {
    method: 'POST', headers: { authorization: `Bearer ${options.token ?? computer.token}` },
  });
}

describe('runtime Gmail grants', () => {
  it('keeps Gmail in limited beta for non-pilots and never counts a pilot grant', async () => {
    const { db } = await createTestPlatformDb({ serializeTransactions: true });
    try {
      const standard = await addComputer(db, 'standard', 'second');
      await addComputer(db, 'standard');
      const pilot = await addComputer(db, 'pilot');
      const app = await appFor(db, false, pilot.owner);
      const denied = await grant(app, standard);
      expect(denied.status).toBe(200);
      expect(await denied.json()).toEqual({ granted: false, reason: 'limited_beta' });
      expect((await grant(app, standard, { omitSlot: true })).status).toBe(401);
      expect((await grant(app, standard, { token: pilot.token })).status).toBe(401);
      expect(await (await grant(app, pilot)).json()).toEqual({ granted: true });
      expect(await db.executor.selectFrom('growth_gmail_grants').select('clerk_user_id').execute()).toEqual([]);
    } finally { await db.destroy(); }
  });

  it('erases an admitted Gmail grant when the owner is deleted', async () => {
    const { db } = await createTestPlatformDb({ serializeTransactions: true });
    try {
      const departing = await addComputer(db, 'departing');
      const staying = await addComputer(db, 'staying');
      const app = await appFor(db, true);
      for (const computer of [departing, staying]) {
        const response = await grant(app, computer);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ granted: true });
      }
      await updateUserMachine(db, departing.machineId, { status: 'deleted', deletedAt: '2026-12-08T10:00:00Z' });
      await eraseOwnerPlatformData(db, departing.owner);
      const rows = await db.executor.selectFrom('growth_gmail_grants').select('clerk_user_id').execute();
      expect(rows).toEqual([{ clerk_user_id: staying.owner }]);
    } finally { await db.destroy(); }
  });
});

describe.skipIf(!freeTierPostgresUrl)('Gmail capacity on real Postgres', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('growth_gmail', 2); });
  afterAll(async () => { await scoped?.close(); });

  it('grants exactly 90 across two pools, keeps retries idempotent and frees a place on release', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const apps = [await appFor(a, true), await appFor(b, true)];
    const computers: Computer[] = [];
    for (let index = 0; index < 91; index += 1) computers.push(await addComputer(a, `grant${index}`));
    const responses = await Promise.all(computers.map((computer, index) => grant(apps[index % 2]!, computer)));
    expect(responses.filter(response => response.status === 200)).toHaveLength(91);
    const results = await Promise.all(responses.map(async response => await response.json() as { granted: boolean; reason?: string }));
    expect(results.filter(result => result.granted)).toHaveLength(90);
    expect(results.filter(result => !result.granted)).toEqual([{ granted: false, reason: 'cap_reached' }]);
    const held = computers[results.findIndex(result => result.granted)]!;
    const refused = computers[results.findIndex(result => !result.granted)]!;
    expect(await (await grant(apps[1]!, held)).json()).toEqual({ granted: true });
    expect(await (await grant(apps[0]!, held, { release: true })).json()).toEqual({ released: true });
    expect(await (await grant(apps[1]!, refused)).json()).toEqual({ granted: true });
    expect(await (await grant(apps[0]!, held)).json()).toEqual({ granted: false, reason: 'cap_reached' });
  });
});
