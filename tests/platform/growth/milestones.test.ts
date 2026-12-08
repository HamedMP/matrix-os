import { Hono } from 'hono';
import { registerGrowthRoutes } from '../../../packages/platform/src/growth/register.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountDeletionRepository } from '../../../packages/platform/src/account-deletion/repository.js';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { sql } from 'kysely';
import { ensurePlatformUser, insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { listOwnerMilestones, recordMilestone } from '../../../packages/platform/src/growth/milestone-repository.js';
import { createMilestoneAnalyticsSender, dispatchMilestoneAnalytics, type MilestoneAnalyticsDelivery } from '../../../packages/platform/src/growth/milestone-analytics.js';
import { createMilestoneRuntimeRoutes } from '../../../packages/platform/src/growth/milestone-runtime-routes.js';
import { buildPlatformRuntimeVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from '../free-tier-postgres-helper.js';

/**
 * Owner milestones (spec 2793 R-ACT-3, §8). Faults detected: two reports both
 * seeing `firstTime`, activation recorded twice or before a completed task, a
 * report accepted without the runtime bearer or for another machine's handle,
 * and prompt or file content reaching PostHog.
 */
const T0 = new Date('2026-12-08T09:00:00.000Z');
const SECRET = 'p'.repeat(40);
const OWNER = 'user_ava';

describe('milestone repository', () => {
  let db: PlatformDB;
  beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('sees firstTime exactly once under 50 concurrent reports, and activates once', async () => {
    const results = await Promise.all(Array.from({ length: 50 }, (_, index) =>
      recordMilestone(db, { clerkUserId: OWNER, milestone: 'agent_task_completed', at: new Date(T0.getTime() + index), harness: 'opencode' })));
    expect(results.filter((result) => result.firstTime)).toHaveLength(1);
    expect(results.filter((result) => result.activated)).toHaveLength(1);
    const rows = await listOwnerMilestones(db, OWNER);
    expect(rows.find((row) => row.milestone === 'agent_task_completed')).toMatchObject({ count: 50, firstAt: T0.toISOString() });
    expect(rows.find((row) => row.milestone === 'activated')).toMatchObject({ count: 1, harness: 'opencode' });
  });

  it('never activates on agent_started alone', async () => {
    expect(await recordMilestone(db, { clerkUserId: OWNER, milestone: 'agent_started', at: T0 })).toEqual({ firstTime: true, activated: false, count: 1 });
    expect((await listOwnerMilestones(db, OWNER)).map((row) => row.milestone)).toEqual(['agent_started']);
  });

  it('keeps the duration of the first occurrence in the durable owner list', async () => {
    await recordMilestone(db, { clerkUserId: OWNER, milestone: 'agent_started', at: T0, durationSeconds: 42 });
    await recordMilestone(db, { clerkUserId: OWNER, milestone: 'agent_started', at: new Date(T0.getTime() + 1), durationSeconds: 5 });
    expect(await listOwnerMilestones(db, OWNER)).toMatchObject([{ milestone: 'agent_started', firstDurationSeconds: 42 }]);
  });
});

describe('milestone runtime route', () => {
  let db: PlatformDB;
  const capture = vi.fn();
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
    capture.mockClear();
    for (const [machineId, owner, handle] of [['m-ava', OWNER, 'ava'], ['m-bob', 'user_bob', 'bob']] as const) {
      await insertUserMachine(db, { machineId, clerkUserId: owner, handle, status: 'running', imageVersion: 'b1',
        provisionedAt: T0.toISOString(), activationState: 'authorized' });
    }
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  const token = (handle: string, machineId: string) =>
    buildPlatformRuntimeVerificationToken({ handle, machineId, runtimeSlot: 'primary' }, SECRET, 1);
  const app = (enabled = true) => createMilestoneRuntimeRoutes({
    db, platformSecret: SECRET, gates: { umbrellaOn: true, enabled: async () => enabled }, now: () => T0,
  });
  const deliver = () => dispatchMilestoneAnalytics(db, {
    signal: new AbortController().signal, now: () => T0,
    send: async ({ event, distinctId, properties }) => { capture(event, distinctId, properties); return true; },
  });
  const report = { milestone: 'agent_task_completed', runRef: 'tab_1-turn_2', harness: 'opencode', occurredAt: T0.toISOString(), durationSeconds: 42 };
  const post = (handle: string, bearer: string | undefined, body: unknown = report, a = app()) =>
    a.request(`/internal/growth/runtimes/${handle}/milestones`, {
      method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    });

  it('acknowledges a report with analytics durably queued even without a sender configured', async () => {
    const runtime = new Hono();
    registerGrowthRoutes(runtime, { db, env: { PLATFORM_SECRET: SECRET, MATRIX_FLAGS: 'all' },
      resolveUserId: async () => OWNER });
    const bearer = token('ava', 'm-ava');
    const fresh = { ...report, occurredAt: new Date().toISOString() };
    expect((await post('ava', bearer, fresh, runtime)).status).toBe(200);
    expect((await post('ava', bearer, fresh, runtime)).status).toBe(200);
    const signal = new AbortController().signal;
    const queuedAt = new Date();
    await dispatchMilestoneAnalytics(db, { signal, now: () => queuedAt });
    expect(await db.executor.selectFrom('growth_milestone_analytics_outbox').select('attempts').execute())
      .toEqual([{ attempts: 0 }, { attempts: 0 }]);
    expect(await dispatchMilestoneAnalytics(db, { signal, now: () => new Date(+queuedAt + 3_600_000),
      send: async () => true })).toBe(2);
  });

  it('confirms owner activation through an analytics outage longer than the gateway retry window', async () => {
    await sql`INSERT INTO growth_milestone_analytics_outbox (clerk_user_id, event, properties, occurred_at, next_at)
      SELECT 'user_filler', 'matrix_agent_started', '{}'::jsonb, now(), now() FROM generate_series(1, 10000)`.execute(db.executor);
    const warn = vi.spyOn(console, 'warn');
    let now = T0;
    const runtime = createMilestoneRuntimeRoutes({
      db, platformSecret: SECRET, gates: { umbrellaOn: true, enabled: async () => true }, now: () => now,
    });
    const bearer = token('ava', 'm-ava');
    const receipt = { milestone: 'agent_task_completed', firstTime: true, activated: true, count: 1 };
    try {
      const first = await post('ava', bearer, report, runtime);
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual(receipt);
      now = new Date(+T0 + 25 * 3_600_000);
      const read = await runtime.request('/internal/growth/runtimes/ava/milestones', {
        headers: { authorization: `Bearer ${bearer}` },
      });
      const { milestones } = await read.json();
      expect(milestones).toHaveLength(2);
      expect(milestones).toEqual(expect.arrayContaining(['agent_task_completed', 'activated'].map(milestone =>
        expect.objectContaining({ milestone, firstAt: T0.toISOString(), count: 1 }))));
      expect(await (await post('ava', bearer, report, runtime)).json()).toEqual(receipt);
      expect(await db.executor.selectFrom('growth_milestone_analytics_outbox')
        .select(sql<number>`count(*)::int`.as('size')).executeTakeFirstOrThrow()).toEqual({ size: 10000 });
      expect(warn).toHaveBeenCalledWith('[growth] milestone analytics discarded', 'queue_full', 2);
    } finally {
      warn.mockRestore();
    }
  });

  it.each(['cancel', 'erase'])('retains the leased event through scheduled deletion until %s', async (outcome) => {
    await post('ava', token('ava', 'm-ava'));
    const env = { ACCOUNT_DELETION_SECRET: 'd'.repeat(48) };
    const deletion = new AccountDeletionRepository(db.kysely, { secret: env.ACCOUNT_DELETION_SECRET, now: () => T0 });
    await deletion.accept({ clerkUserId: OWNER, appleTokens: [] }, false);
    const send = vi.fn(async () => true);
    const signal = new AbortController().signal;
    await dispatchMilestoneAnalytics(db, { env, send, signal, now: () => T0 });
    expect(send).not.toHaveBeenCalled();
    const queued = () => db.executor.selectFrom('growth_milestone_analytics_outbox').select('id').execute();
    expect(await queued()).toHaveLength(2);
    if (outcome === 'cancel') {
      await db.executor.updateTable('account_deletion_jobs').set({ billing_stopped: true }).execute();
      await deletion.cancel(OWNER);
      expect(await dispatchMilestoneAnalytics(db, { env, send, signal, now: () => new Date(+T0 + 3_600_000) })).toBe(2);
    } else {
      await db.executor.updateTable('user_machines').set({ status: 'deleted', deleted_at: T0.toISOString() })
        .where('clerk_user_id', '=', OWNER).execute();
      await eraseOwnerPlatformData(db, OWNER);
    }
    expect(await queued()).toEqual([]);
  });

  it('keeps an event when deletion is accepted while ingestion is rejecting the request', async () => {
    await post('ava', token('ava', 'm-ava'), { ...report, milestone: 'agent_started' });
    const env = { ACCOUNT_DELETION_SECRET: 'd'.repeat(48) };
    const deletion = new AccountDeletionRepository(db.kysely, { secret: env.ACCOUNT_DELETION_SECRET, now: () => T0 });
    const signal = new AbortController().signal;
    const fetchImpl = vi.fn(async () => {
      await deletion.accept({ clerkUserId: OWNER, appleTokens: [] }, false);
      return new Response(null, { status: 400 });
    });
    const send = createMilestoneAnalyticsSender(env, { token: 'test-token', host: 'https://analytics.test' }, fetchImpl)!;
    await dispatchMilestoneAnalytics(db, { env, send, signal, now: () => T0 });
    expect(await db.executor.selectFrom('growth_milestone_analytics_outbox').select('id').execute()).toHaveLength(1);
    await db.executor.updateTable('account_deletion_jobs').set({ billing_stopped: true }).execute();
    await deletion.cancel(OWNER);
    expect(await dispatchMilestoneAnalytics(db, { env, send: async () => true, signal,
      now: () => new Date(+T0 + 3_600_000) })).toBe(1);
  });

  it('discards a terminal analytics lease whose final attempt stopped before acknowledgment', async () => {
    await post('ava', token('ava', 'm-ava'), { ...report, milestone: 'agent_started' });
    await db.executor.updateTable('growth_milestone_analytics_outbox').set({ attempts: 16 }).execute();
    const send = vi.fn(async () => true);
    expect(await dispatchMilestoneAnalytics(db, { signal: new AbortController().signal, now: () => T0, send })).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(await db.executor.selectFrom('growth_milestone_analytics_outbox').select('id').execute()).toEqual([]);
  });

  it.each(['rejection', 'retention', 'retry_limit'])('discards a terminal analytics delivery with a diagnostic (%s)', async (reason) => {
    await post('ava', token('ava', 'm-ava'), { ...report, milestone: 'agent_started' });
    if (reason === 'retry_limit') {
      await db.executor.updateTable('growth_milestone_analytics_outbox').set({ attempts: 15 }).execute();
    }
    const fetchImpl = vi.fn(async () => new Response(null, { status: reason === 'rejection' ? 400 : 503 }));
    const send = createMilestoneAnalyticsSender({}, { token: 'test-token', host: 'https://analytics.test' }, fetchImpl)!;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const now = reason === 'retention' ? new Date(+T0 + 31 * 86_400_000) : T0;
      expect(await dispatchMilestoneAnalytics(db, { signal: new AbortController().signal, now: () => now, send })).toBe(0);
      expect(await db.executor.selectFrom('growth_milestone_analytics_outbox').select('id').execute()).toEqual([]);
      expect(warn.mock.calls.flat().join(' ')).toContain(reason);
    } finally { warn.mockRestore(); }
  });

  it('commits pending activation analytics with the receipt and retries the same event id', async () => {
    const runtime = createMilestoneRuntimeRoutes({
      db, platformSecret: SECRET, gates: { umbrellaOn: true, enabled: async () => true },
      now: () => T0,
    });
    const bearer = token('ava', 'm-ava');
    expect(await (await post('ava', bearer, report, runtime)).json()).toMatchObject({ activated: true, count: 1 });
    expect(await (await post('ava', bearer, report, runtime)).json()).toMatchObject({ activated: true, count: 1 });
    const { rows } = await sql<{ outbox: string | null }>`
      SELECT to_regclass('growth_milestone_analytics_outbox')::text AS outbox
    `.execute(db.executor);
    expect(rows[0]?.outbox, 'an accepted activation must survive a process restart awaiting delivery').toBe('growth_milestone_analytics_outbox');
    const { rows: pending } = await sql<{ event: string }>`
      SELECT event FROM growth_milestone_analytics_outbox ORDER BY event
    `.execute(db.executor);
    expect(pending.map(({ event }) => event)).toEqual(['matrix_activated', 'matrix_agent_task_completed']);
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 503 }));
    const send = createMilestoneAnalyticsSender({ MATRIX_INTERNAL_CLERK_IDS: OWNER },
      { host: 'https://analytics.test', token: 'test-token' }, fetchImpl)!;
    let deliveryAt = new Date(T0.getTime() + 60_000);
    const options = { send, now: () => deliveryAt, signal: new AbortController().signal };
    expect(await dispatchMilestoneAnalytics(db, options)).toBe(0);
    fetchImpl.mockImplementation(async () => new Response(null, { status: 200 }));
    deliveryAt = new Date(deliveryAt.getTime() + 60_000);
    expect(await dispatchMilestoneAnalytics(db, options)).toBe(2);
    expect(await dispatchMilestoneAnalytics(db, options)).toBe(0);
    const activation = fetchImpl.mock.calls
      .map(([, request]) => JSON.parse(String(request?.body)).batch[0]).filter(({ event }) => event === 'matrix_activated');
    expect(activation).toHaveLength(2);
    expect(activation[0]).toMatchObject({ distinct_id: OWNER, uuid: expect.any(String), timestamp: T0.toISOString(),
      properties: { harness: 'opencode', first_time: true, duration_seconds: 42, count: 1, $set: { matrix_internal: true } } });
    expect(activation[1]).toEqual(activation[0]);
    expect(JSON.stringify(activation)).not.toContain(report.runRef);

    await sql`ALTER TABLE growth_milestone_analytics_outbox ADD CONSTRAINT test_reject_activation
      CHECK (event <> 'matrix_activated')`.execute(db.executor);
    expect((await post('bob', token('bob', 'm-bob'), report, runtime)).status).toBe(503);
    expect(await listOwnerMilestones(db, 'user_bob')).toEqual([]);
    expect(await db.executor.selectFrom('growth_milestone_receipts').select('run_ref')
      .where('clerk_user_id', '=', 'user_bob').execute()).toEqual([]);
  });

  it('records with the runtime bearer and reports activation once', async () => {
    const first = await post('ava', token('ava', 'm-ava'));
    expect(await first.json()).toEqual({ milestone: 'agent_task_completed', firstTime: true, activated: true, count: 1 });
    const second = await post('ava', token('ava', 'm-ava'), { ...report, runRef: 'tab_1-turn_3' });
    expect(await second.json()).toMatchObject({ firstTime: false, activated: false, count: 2 });
    expect(await deliver()).toBe(3);
    expect(capture).toHaveBeenCalledWith('matrix_activated', OWNER, expect.objectContaining({ harness: 'opencode', duration_seconds: 42 }));
    expect(capture.mock.calls.filter(([event]) => event === 'matrix_activated')).toHaveLength(1);
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(/tab_1|turn/);
  });

  it('answers a retried report (lost response) with the first result and does not count it again', async () => {
    const first = await (await post('ava', token('ava', 'm-ava'))).json();
    const retry = await (await post('ava', token('ava', 'm-ava'))).json();
    expect(first).toEqual({ milestone: 'agent_task_completed', firstTime: true, activated: true, count: 1 });
    expect(retry).toEqual(first);
    // The replay is not counted again in analytics either.
    expect(await deliver()).toBe(2);
    expect(capture.mock.calls.filter(([event]) => event === 'matrix_activated')).toHaveLength(1);
    expect((await listOwnerMilestones(db, OWNER)).find((row) => row.milestone === 'agent_task_completed')?.count).toBe(1);
  });

  it('records week2_return once, only for an active day on days 8 to 14 after sign-up', async () => {
    await ensurePlatformUser(db, { clerkId: OWNER, handle: 'ava', displayName: 'Ava Lee', email: 'ava@example.com', containerId: 'clerk:ava' });
    const dayMs = 86_400_000;
    await db.executor.updateTable('users').set({ created_at: new Date(T0.getTime() - 8 * dayMs).toISOString() as never }).where('clerk_id', '=', OWNER).execute();
    const active = (offset: number) => post('ava', token('ava', 'm-ava'), {
      milestone: 'active_day', runRef: `run-${offset}`, occurredAt: new Date(T0.getTime() + offset * dayMs).toISOString(),
    });
    await active(-1);
    expect((await listOwnerMilestones(db, OWNER)).map((row) => row.milestone)).toEqual(['active_day']);
    await active(0);
    await active(1);
    expect((await listOwnerMilestones(db, OWNER)).find((row) => row.milestone === 'week2_return')).toMatchObject({ count: 1 });
    expect(await deliver()).toBe(1);
    expect(capture.mock.calls.filter(([event]) => event === 'matrix_week2_return')).toEqual([['matrix_week2_return', OWNER, { days_after_signup: 8 }]]);
  });

  it('counts an active day once across two computers with different run references', async () => {
    await insertUserMachine(db, { machineId: 'm-ava-2', clerkUserId: OWNER, handle: 'ava', status: 'running', imageVersion: 'b1',
      runtimeSlot: 'second', provisionedAt: T0.toISOString(), activationState: 'authorized' });
    const secondToken = buildPlatformRuntimeVerificationToken({ handle: 'ava', machineId: 'm-ava-2', runtimeSlot: 'second' }, SECRET, 1);
    const first = await post('ava', token('ava', 'm-ava'), {
      milestone: 'active_day', runRef: 'day-2026-12-08', occurredAt: T0.toISOString(),
    });
    expect(await first.json()).toMatchObject({ count: 1 });
    const second = (at: Date) => app().request('/internal/growth/runtimes/ava/milestones?runtimeSlot=second', {
      method: 'POST',
      headers: { authorization: `Bearer ${secondToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ milestone: 'active_day', runRef: 'other-computer-run', occurredAt: at.toISOString() }),
    });
    expect(await (await second(new Date('2026-12-08T23:59:59Z'))).json()).toMatchObject({ count: 1 });
    expect(await (await second(new Date('2026-12-09T00:00:00Z'))).json()).toMatchObject({ count: 2 });
    expect((await listOwnerMilestones(db, OWNER)).find(row => row.milestone === 'active_day')?.count).toBe(2);
  });

  it('replays the same active-day receipt when clock correction crosses midnight', async () => {
    const before = new Date('2026-12-08T23:59:59Z');
    const after = new Date('2026-12-09T00:00:01Z');
    let serverTime = before;
    const runtime = createMilestoneRuntimeRoutes({
      db, platformSecret: SECRET, gates: { umbrellaOn: true, enabled: async () => true }, now: () => serverTime,
    });
    const activeReport = { milestone: 'active_day', runRef: 'old-clock-report', occurredAt: '2020-01-01T00:00:00Z' };
    const first = await (await post('ava', token('ava', 'm-ava'), activeReport, runtime)).json();
    expect(first).toMatchObject({ firstTime: true, count: 1 });
    serverTime = after;
    expect(await (await post('ava', token('ava', 'm-ava'), activeReport, runtime)).json()).toEqual(first);
    expect(await (await post('ava', token('ava', 'm-ava'), {
      ...activeReport, runRef: 'today-report', occurredAt: after.toISOString(),
    }, runtime)).json()).toMatchObject({ firstTime: false, count: 2 });
  });

  it('checks a second runtime slot against its own machine when the gateway names the slot', async () => {
    await insertUserMachine(db, { machineId: 'm-ava-2', clerkUserId: OWNER, handle: 'ava', status: 'running', imageVersion: 'b1',
      runtimeSlot: 'second', provisionedAt: T0.toISOString(), activationState: 'authorized' });
    const secondToken = buildPlatformRuntimeVerificationToken({ handle: 'ava', machineId: 'm-ava-2', runtimeSlot: 'second' }, SECRET, 1);
    const send = (query: string, bearer: string) => app().request(`/internal/growth/runtimes/ava/milestones${query}`, {
      method: 'POST', body: JSON.stringify(report), headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
    });
    expect((await send('?runtimeSlot=second', secondToken)).status).toBe(200);
    // Without the slot the primary runtime is meant, so the second runtime's token does not match.
    expect((await send('', secondToken)).status).toBe(401);
    expect((await send('?runtimeSlot=Bad_Slot', secondToken)).status).toBe(401);
  });

  it('writes nothing for an owner whose account deletion has started', async () => {
    const secret = 'milestone-deletion-secret-with-32-bytes';
    vi.stubEnv('ACCOUNT_DELETION_SECRET', secret);
    try {
      const { AccountDeletionRepository } = await import('../../../packages/platform/src/account-deletion/repository.js');
      await new AccountDeletionRepository(db.kysely, { secret, now: () => T0 }).accept({ clerkUserId: OWNER, appleTokens: [] }, false);
      expect((await post('ava', token('ava', 'm-ava'))).status).toBe(401);
      expect(await listOwnerMilestones(db, OWNER)).toEqual([]);
      expect(await db.executor.selectFrom('growth_milestone_receipts').selectAll().execute()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses a missing or other-machine bearer with 401', async () => {
    expect((await post('ava', undefined)).status).toBe(401);
    expect((await post('ava', token('bob', 'm-bob'))).status).toBe(401);
    expect((await post('nobody', token('ava', 'm-ava'))).status).toBe(401);
    expect(await listOwnerMilestones(db, OWNER)).toHaveLength(0);
  });

  it('validates the body, limits it to 8 KiB, and answers 503 when the gate is off', async () => {
    expect((await post('ava', token('ava', 'm-ava'), { ...report, milestone: 'activated' })).status).toBe(400);
    expect((await post('ava', token('ava', 'm-ava'), { ...report, runRef: '../x' })).status).toBe(400);
    expect((await post('ava', token('ava', 'm-ava'), { ...report, pad: 'x'.repeat(9000) })).status).toBe(400);
    expect((await post('ava', token('ava', 'm-ava'), report, app(false))).status).toBe(503);
  });

  it('clamps a report far from the platform clock to the platform clock', async () => {
    await post('ava', token('ava', 'm-ava'), { ...report, occurredAt: '2020-01-01T00:00:00.000Z' });
    expect((await listOwnerMilestones(db, OWNER))[0]?.firstAt).toBe(T0.toISOString());
  });
});

describe.skipIf(!freeTierPostgresUrl)('milestones against real Postgres', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('growth_milestones', 2); });
  afterAll(async () => { await scoped?.close(); });

  it('bounds the analytics queue across two owners and confirms both activations', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    await sql`INSERT INTO growth_milestone_analytics_outbox (clerk_user_id, event, properties, occurred_at, next_at)
      SELECT 'user_filler', 'matrix_agent_started', '{}'::jsonb, now(), now() FROM generate_series(1, 9998)`.execute(a.executor);
    try {
      const record = (db: PlatformDB, owner: string) => recordMilestone(db, {
        clerkUserId: owner, milestone: 'agent_task_completed', at: T0, runRef: 'queue-cap', analyticsQueuedAt: T0,
      });
      const receipt = { firstTime: true, activated: true, count: 1 };
      expect(await Promise.all([record(a, 'user_one'), record(b, 'user_two')])).toEqual([receipt, receipt]);
      const batches = await a.executor.selectFrom('growth_milestone_analytics_outbox').select('clerk_user_id')
        .select(sql<number>`count(*)::int`.as('size')).where('clerk_user_id', '!=', 'user_filler')
        .groupBy('clerk_user_id').execute();
      expect(batches).toEqual([{ clerk_user_id: expect.stringMatching(/^user_(one|two)$/), size: 2 }]);
      for (const owner of ['user_one', 'user_two']) {
        expect(await listOwnerMilestones(b, owner)).toHaveLength(2);
        expect(await record(b, owner)).toEqual({ ...receipt, replayed: true });
      }
    } finally {
      await a.executor.deleteFrom('growth_milestone_analytics_outbox').where('clerk_user_id', 'in', ['user_filler', 'user_one', 'user_two']).execute();
    }
  });

  it('lets a second worker deliver another event while the first event is leased', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    await recordMilestone(a, {
      clerkUserId: 'user_leased', milestone: 'agent_task_completed', at: T0, analyticsQueuedAt: T0,
    });
    const signal = new AbortController().signal;
    const leased = Promise.withResolvers<MilestoneAnalyticsDelivery>();
    const release = Promise.withResolvers<void>();
    const first = dispatchMilestoneAnalytics(a, { signal, now: () => T0, send: async (event) => {
      leased.resolve(event);
      await release.promise;
      return false;
    } });
    const second = vi.fn(async (_event: MilestoneAnalyticsDelivery) => true);
    try {
      const event = await Promise.race([leased.promise, first.then(() => { throw new Error('test event was not leased'); })]);
      expect(await dispatchMilestoneAnalytics(b, { signal, now: () => T0, send: second })).toBe(1);
      expect(second).toHaveBeenCalledOnce();
      expect(second.mock.calls[0]?.[0].id).not.toBe(event.id);
    } finally {
      release.resolve();
      await first;
    }
    const retry = vi.fn(async (_event: MilestoneAnalyticsDelivery) => true);
    expect(await dispatchMilestoneAnalytics(b, { signal, now: () => new Date(T0.getTime() + 60_000), send: retry })).toBe(1);
    expect(retry).toHaveBeenCalledWith(await leased.promise);
  });

  it('sees firstTime once across independent pools', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const results = await Promise.all(Array.from({ length: 50 }, (_, index) =>
      recordMilestone(index % 2 ? a : b, { clerkUserId: 'user_race', milestone: 'agent_task_completed', at: T0 })));
    expect(results.filter((result) => result.firstTime)).toHaveLength(1);
    expect(results.filter((result) => result.activated)).toHaveLength(1);
  });

  it('retries the qualifying active day if recording its week-two return fails', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    await ensurePlatformUser(a, { clerkId: OWNER, handle: 'ava', displayName: 'Ava Lee', email: 'ava@example.com', containerId: 'clerk:ava' });
    await a.executor.updateTable('users')
      .set({ created_at: new Date(T0.getTime() - 8 * 86_400_000).toISOString() as never }).where('clerk_id', '=', OWNER).execute();
    await insertUserMachine(a, { machineId: 'm-ava', clerkUserId: OWNER, handle: 'ava', status: 'running', imageVersion: 'b1',
      provisionedAt: T0.toISOString(), activationState: 'authorized' });
    const capture = vi.fn();
    const token = buildPlatformRuntimeVerificationToken({ handle: 'ava', machineId: 'm-ava', runtimeSlot: 'primary' }, SECRET, 1);
    const active = (db: PlatformDB, day: number) => createMilestoneRuntimeRoutes({
      db, platformSecret: SECRET, gates: { umbrellaOn: true, enabled: async () => true }, analyticsEnabled: true, now: () => T0,
    }).request('/internal/growth/runtimes/ava/milestones', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ milestone: 'active_day', runRef: `run-${day}`, occurredAt: new Date(T0.getTime() + day * 86_400_000).toISOString() }),
    });
    await sql`ALTER TABLE growth_owner_milestones ADD CONSTRAINT test_week2_write_failure
      CHECK (milestone <> 'week2_return')`.execute(a.executor);
    try {
      expect((await active(a, 0)).status).toBe(503);
    } finally {
      await sql`ALTER TABLE growth_owner_milestones DROP CONSTRAINT test_week2_write_failure`.execute(a.executor);
    }

    const retry = await active(a, 0);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ firstTime: true, count: 1 });
    expect((await listOwnerMilestones(b, OWNER)).find((row) => row.milestone === 'week2_return')).toMatchObject({ count: 1 });
    expect(await b.executor.selectFrom('growth_milestone_analytics_outbox').select(['event', 'properties']).execute())
      .toEqual([{ event: 'matrix_week2_return', properties: { days_after_signup: 8 } }]);

    const duplicates = await Promise.all([active(a, 0), active(b, 1)]);
    expect(duplicates.map((response) => response.status)).toEqual([200, 200]);
    expect((await listOwnerMilestones(a, OWNER)).find((row) => row.milestone === 'week2_return')).toMatchObject({ count: 1 });
    expect(await dispatchMilestoneAnalytics(b, {
      now: () => T0, signal: new AbortController().signal,
      send: async ({ event, distinctId, properties }) => { capture(event, distinctId, properties); return true; },
    })).toBe(1);
    expect(capture.mock.calls).toEqual([['matrix_week2_return', OWNER, { days_after_signup: 8 }]]);
  });
});
