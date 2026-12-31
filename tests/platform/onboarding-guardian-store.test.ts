import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlatformDb, type PlatformDB } from '../../packages/platform/src/db.js';
import {
  dismissGuardianMessage,
  ensureGuardianState,
  getActivePreVpsMessage,
  getGuardianState,
  insertGuardianIncident,
  listActiveGuardianUsers,
  listGuardianIncidentsAfter,
  purgeExpiredGuardianRows,
  recordGuardianMilestone,
  reserveGuardianMessage,
  setGuardianMuted,
} from '../../packages/platform/src/db.js';
import { sql } from 'kysely';
import { listGuardianStallRules } from '../../packages/platform/src/database/onboarding-guardian.js';
import { migrateOnboardingGuardian } from '../../packages/platform/src/database/migrations/onboarding-guardian.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { AccountDeletionRepository } from '../../packages/platform/src/account-deletion/repository.js';

const DAY_MS = 86_400_000;
const T0 = new Date('2026-12-01T10:00:00.000Z');
const USER = 'user_guardian_a';
const at = (ms: number) => new Date(T0.getTime() + ms);

function reserve(db: PlatformDB, incidentId: string, now = T0, surface: 'pre_vps' | 'vps' = 'pre_vps', clerkUserId = USER) {
  return reserveGuardianMessage(db, { clerkUserId, incidentId, surface, text: 'Payment is still settling.', now });
}

function incident(dedupKey: string, receivedAt = T0, clerkUserId = USER) {
  return {
    clerkUserId, handle: 'guardian-a', source: 'vps', ruleId: 'gateway-crash-loop', errorClass: 'crash_loop',
    phase: 'first_run', payload: { count: 3, service: 'matrix-gateway' }, dedupKey, receivedAt,
  };
}

describe('onboarding guardian store', () => {
  let db: PlatformDB;
  beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('seeds the stall rules once, with ready_without_chat disabled until the fleet reports first chats', async () => {
    const rules = await db.executor.selectFrom('onboarding_stall_rules')
      .select(['phase', 'max_duration_seconds', 'enabled']).orderBy('phase').execute();
    expect(rules).toEqual([
      { phase: 'first_run', max_duration_seconds: 1800, enabled: true },
      { phase: 'payment_settling', max_duration_seconds: 600, enabled: true },
      { phase: 'provisioning', max_duration_seconds: 900, enabled: true },
      { phase: 'ready_without_chat', max_duration_seconds: 86400, enabled: false },
    ]);
  });

  it('lists only enabled stall rules', async () => {
    expect((await listGuardianStallRules(db)).map(rule => rule.phase)).toEqual(['first_run', 'payment_settling', 'provisioning']);
    await db.executor.updateTable('onboarding_stall_rules').set({ enabled: true }).where('phase', '=', 'ready_without_chat').execute();
    await db.executor.updateTable('onboarding_stall_rules').set({ enabled: false }).where('phase', '=', 'first_run').execute();
    expect((await listGuardianStallRules(db)).map(rule => rule.phase)).toEqual(['payment_settling', 'provisioning', 'ready_without_chat']);
  });

  it('keeps an operator enable across migration reruns', async () => {
    await db.executor.updateTable('onboarding_stall_rules').set({ enabled: true }).where('phase', '=', 'ready_without_chat').execute();
    await migrateOnboardingGuardian(db.kysely);
    const row = await db.executor.selectFrom('onboarding_stall_rules').select('enabled').where('phase', '=', 'ready_without_chat').executeTakeFirstOrThrow();
    expect(row.enabled).toBe(true);
  });

  it('adds the enabled column to a table seeded by an earlier layer and disables ready_without_chat once', async () => {
    await sql`ALTER TABLE onboarding_stall_rules DROP COLUMN enabled`.execute(db.kysely);
    await migrateOnboardingGuardian(db.kysely);
    const rules = await db.executor.selectFrom('onboarding_stall_rules').select(['phase', 'enabled']).orderBy('phase').execute();
    expect(rules.filter(rule => !rule.enabled).map(rule => rule.phase)).toEqual(['ready_without_chat']);
  });

  it('starts a 14 day window once and never moves it', async () => {
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    await ensureGuardianState(db, { clerkUserId: USER, now: at(5 * DAY_MS) });
    const state = await getGuardianState(db, USER);
    expect(state?.windowStartedAt).toBe(T0.toISOString());
    expect(state?.windowEndsAt).toBe(at(14 * DAY_MS).toISOString());
  });

  it('allows three messages per UTC day, then refuses with daily_limit', async () => {
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    for (const id of ['ginc_1', 'ginc_2', 'ginc_3']) {
      const result = await reserve(db, id);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.id).toMatch(/^gmsg_[a-f0-9]{32}$/);
    }
    expect(await reserve(db, 'ginc_4')).toEqual({ ok: false, reason: 'daily_limit' });
    // The refused reservation left no message behind.
    const messages = await db.executor.selectFrom('onboarding_guardian_messages').select('incident_id').execute();
    expect(messages.map(row => row.incident_id).sort()).toEqual(['ginc_1', 'ginc_2', 'ginc_3']);
    expect((await getGuardianState(db, USER))?.messagesToday).toBe(3);
  });

  it('resets the daily count when the stored day is not today', async () => {
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    await db.executor.updateTable('onboarding_guardian_state')
      .set({ messages_day: '2026-11-30', messages_today: 3 }).where('clerk_user_id', '=', USER).execute();
    const result = await reserve(db, 'ginc_next_day');
    expect(result.ok).toBe(true);
    const state = await getGuardianState(db, USER);
    expect(state?.messagesDay).toBe('2026-12-01');
    expect(state?.messagesToday).toBe(1);
    expect(state?.lastMessageAt).toBe(T0.toISOString());
  });

  it('never resets the count for a late reserve from an earlier UTC day', async () => {
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    const nextDay = new Date('2026-12-02T00:00:05.000Z');
    const lateSameDay = new Date('2026-12-01T23:59:59.000Z');
    expect((await reserve(db, 'ginc_d1', nextDay)).ok).toBe(true);
    // A reserve stamped with the earlier day counts against the stored, later day.
    expect((await reserve(db, 'ginc_late_d0', lateSameDay)).ok).toBe(true);
    let state = await getGuardianState(db, USER);
    expect(state).toMatchObject({ messagesDay: '2026-12-02', messagesToday: 2, lastMessageAt: nextDay.toISOString() });
    expect((await reserve(db, 'ginc_d1_b', nextDay)).ok).toBe(true);
    expect(await reserve(db, 'ginc_late_d0_b', lateSameDay)).toEqual({ ok: false, reason: 'daily_limit' });
    state = await getGuardianState(db, USER);
    expect(state).toMatchObject({ messagesDay: '2026-12-02', messagesToday: 3 });
  });

  it('refuses a muted user', async () => {
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    expect(await setGuardianMuted(db, 'user_untracked', true)).toBe(false);
    expect(await setGuardianMuted(db, USER, true)).toBe(true);
    expect(await reserve(db, 'ginc_muted')).toEqual({ ok: false, reason: 'muted' });
    await setGuardianMuted(db, USER, false);
    expect((await reserve(db, 'ginc_muted')).ok).toBe(true);
  });

  it('sends at most one message per incident without spending the daily budget', async () => {
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    expect((await reserve(db, 'ginc_same')).ok).toBe(true);
    expect(await reserve(db, 'ginc_same')).toEqual({ ok: false, reason: 'duplicate' });
    expect((await getGuardianState(db, USER))?.messagesToday).toBe(1);
  });

  it('refuses users without guardian state or past their window', async () => {
    expect(await reserve(db, 'ginc_none')).toEqual({ ok: false, reason: 'inactive' });
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    expect(await reserve(db, 'ginc_late', at(14 * DAY_MS))).toEqual({ ok: false, reason: 'inactive' });
    expect(await db.executor.selectFrom('onboarding_guardian_messages').selectAll().execute()).toEqual([]);
  });

  it('refuses new messages once the owner has scheduled account deletion', async () => {
    const secret = 'guardian-deletion-secret-with-32-bytes!';
    vi.stubEnv('ACCOUNT_DELETION_SECRET', secret);
    try {
      await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
      await new AccountDeletionRepository(db.kysely, { secret, now: () => T0 })
        .accept({ clerkUserId: USER, appleTokens: [] }, false);
      expect(await reserve(db, 'ginc_deleting')).toEqual({ ok: false, reason: 'inactive' });
      expect(await db.executor.selectFrom('onboarding_guardian_messages').selectAll().execute()).toEqual([]);
      expect((await getGuardianState(db, USER))?.messagesToday).toBe(0);
    } finally { vi.unstubAllEnvs(); }
  });

  it('rejects message text over 600 characters', async () => {
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    await expect(reserveGuardianMessage(db, {
      clerkUserId: USER, incidentId: 'ginc_long', surface: 'vps', text: 'x'.repeat(601), now: T0,
    })).rejects.toThrow(RangeError);
  });

  it('records the first chat milestone once, only for tracked users', async () => {
    await recordGuardianMilestone(db, { clerkUserId: 'user_untracked', milestone: 'first_chat_ok', at: T0 });
    expect(await getGuardianState(db, 'user_untracked')).toBeUndefined();
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    await recordGuardianMilestone(db, { clerkUserId: USER, milestone: 'first_chat_ok', at: at(1000) });
    await recordGuardianMilestone(db, { clerkUserId: USER, milestone: 'first_chat_ok', at: at(9000) });
    expect((await getGuardianState(db, USER))?.firstChatOkAt).toBe(at(1000).toISOString());
  });

  it('shows the latest undismissed, unexpired pre-VPS message to its owner only', async () => {
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    await reserve(db, 'ginc_vps', T0, 'vps');
    const first = await reserve(db, 'ginc_card', T0);
    if (!first.ok) throw new Error('reserve failed');
    const active = await getActivePreVpsMessage(db, USER, at(1000));
    expect(active).toMatchObject({ id: first.id, text: 'Payment is still settling.', createdAt: T0.toISOString() });
    expect(await getActivePreVpsMessage(db, USER, at(7 * DAY_MS))).toBeUndefined();
    expect(await dismissGuardianMessage(db, 'user_other', first.id)).toBe(false);
    expect(await dismissGuardianMessage(db, USER, first.id)).toBe(true);
    expect(await dismissGuardianMessage(db, USER, first.id)).toBe(false);
    expect(await getActivePreVpsMessage(db, USER, at(1000))).toBeUndefined();
  });

  it('deduplicates incidents and pages them by cursor', async () => {
    expect(await insertGuardianIncident(db, incident('k1'))).toBe('inserted');
    expect(await insertGuardianIncident(db, incident('k1'))).toBe('duplicate');
    expect(await insertGuardianIncident(db, incident('k2'))).toBe('inserted');
    expect(await insertGuardianIncident(db, incident('k3'))).toBe('inserted');
    const first = await listGuardianIncidentsAfter(db, null, 2);
    expect(first.items.map(item => item.dedupKey)).toEqual(['k1', 'k2']);
    expect(first.items[0]).toMatchObject({ ruleId: 'gateway-crash-loop', payload: { count: 3, service: 'matrix-gateway' } });
    expect(first.items[0]?.id).toMatch(/^ginc_[a-f0-9]{32}$/);
    const second = await listGuardianIncidentsAfter(db, first.nextCursor, 2);
    expect(second.items.map(item => item.dedupKey)).toEqual(['k3']);
    expect((await listGuardianIncidentsAfter(db, second.nextCursor, 2)).items).toEqual([]);
  });

  it('lists only users inside their window, paged by cursor', async () => {
    await ensureGuardianState(db, { clerkUserId: 'user_a', now: T0 });
    await ensureGuardianState(db, { clerkUserId: 'user_b', now: T0 });
    await ensureGuardianState(db, { clerkUserId: 'user_old', now: at(-20 * DAY_MS) });
    const page = await listActiveGuardianUsers(db, T0, 1, null);
    expect(page.items.map(item => item.clerkUserId)).toEqual(['user_a']);
    const next = await listActiveGuardianUsers(db, T0, 500, page.nextCursor);
    expect(next.items.map(item => item.clerkUserId)).toEqual(['user_b']);
    expect(next.nextCursor).toBeNull();
  });

  it('deletes guardian state 30 days after the window ends', async () => {
    await ensureGuardianState(db, { clerkUserId: USER, now: T0 });
    await reserve(db, 'ginc_old');
    const windowEnd = 14 * DAY_MS;
    await purgeExpiredGuardianRows(db, at(windowEnd + 30 * DAY_MS - 1));
    expect(await getGuardianState(db, USER)).toBeDefined();
    const purged = await purgeExpiredGuardianRows(db, at(windowEnd + 30 * DAY_MS + 1));
    expect(purged.states).toBe(1);
    expect(await getGuardianState(db, USER)).toBeUndefined();
    expect(await db.executor.selectFrom('onboarding_guardian_messages').selectAll().execute()).toEqual([]);
  });

  it('deletes incidents older than 30 days unless their owner still has guardian state', async () => {
    const now = at(40 * DAY_MS);
    await ensureGuardianState(db, { clerkUserId: 'user_live', now: at(35 * DAY_MS) });
    await insertGuardianIncident(db, incident('old_orphan', T0, 'user_gone'));
    await insertGuardianIncident(db, incident('old_live', T0, 'user_live'));
    await insertGuardianIncident(db, incident('recent_orphan', at(39 * DAY_MS), 'user_gone'));
    const purged = await purgeExpiredGuardianRows(db, now);
    expect(purged.incidents).toBe(1);
    const left = await db.executor.selectFrom('onboarding_guardian_incidents').select('dedup_key').orderBy('dedup_key').execute();
    expect(left.map(row => row.dedup_key)).toEqual(['old_live', 'recent_orphan']);
  });
});

const postgresUrl = process.env.MATRIX_TEST_POSTGRES_URL;
const describePostgres = postgresUrl ? describe : describe.skip;

describePostgres('onboarding guardian reserve on PostgreSQL', () => {
  const schema = `guardian_reserve_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Pool;
  let dbA: PlatformDB;
  let dbB: PlatformDB;

  function connectionUrl(applicationName: string): string {
    if (!postgresUrl) throw new Error('MATRIX_TEST_POSTGRES_URL is required');
    const url = new URL(postgresUrl);
    url.searchParams.set('options', `-c search_path=${schema},public -c statement_timeout=5000 -c lock_timeout=4000`);
    url.searchParams.set('application_name', applicationName);
    return url.toString();
  }

  async function waitForLock(applicationName: string): Promise<void> {
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      const result = await admin.query<{ waiting: boolean }>(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE application_name = $1 AND wait_event_type = 'Lock') AS waiting`, [applicationName]);
      if (result.rows[0]?.waiting) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${applicationName} to block on a row lock`);
  }

  beforeAll(async () => {
    if (!postgresUrl) return;
    if (!new URL(postgresUrl).pathname.toLowerCase().includes('test')) {
      throw new Error('MATRIX_TEST_POSTGRES_URL must name a test database');
    }
    admin = new pg.Pool({ connectionString: postgresUrl, max: 2 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    dbA = createPlatformDb(connectionUrl('guardian-reserve-a'));
    await dbA.ready;
    dbB = createPlatformDb(connectionUrl('guardian-reserve-b'));
    await dbB.ready;
  });

  afterAll(async () => {
    if (!postgresUrl) return;
    await Promise.all([dbA?.destroy(), dbB?.destroy()]);
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    }
  });

  it('lets exactly one of two parallel reserves spend the last daily slot', async () => {
    await ensureGuardianState(dbA, { clerkUserId: USER, now: T0 });
    await dbA.executor.updateTable('onboarding_guardian_state')
      .set({ messages_day: '2026-12-01', messages_today: 2 }).where('clerk_user_id', '=', USER).execute();
    // Hold the state row so both reserves queue on it and re-check the limit after the holder commits.
    const holder = await admin.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT 1 FROM "${schema}".onboarding_guardian_state WHERE clerk_user_id = $1 FOR UPDATE`, [USER]);
      const racing = Promise.all([reserve(dbA, 'ginc_race_a'), reserve(dbB, 'ginc_race_b')]);
      await waitForLock('guardian-reserve-a');
      await waitForLock('guardian-reserve-b');
      await holder.query('COMMIT');
      const results = await racing;
      expect(results.filter(result => result.ok)).toHaveLength(1);
      expect(results.filter(result => !result.ok)).toEqual([{ ok: false, reason: 'daily_limit' }]);
    } finally {
      holder.release();
    }
    expect((await getGuardianState(dbA, USER))?.messagesToday).toBe(3);
    expect(await dbA.executor.selectFrom('onboarding_guardian_messages').select('id').execute()).toHaveLength(1);
  });

  it('lets exactly one of two parallel reserves for the same incident succeed', async () => {
    const user = 'user_guardian_same_incident';
    await ensureGuardianState(dbA, { clerkUserId: user, now: T0 });
    const results = await Promise.all([
      reserve(dbA, 'ginc_same_race', T0, 'pre_vps', user), reserve(dbB, 'ginc_same_race', T0, 'pre_vps', user),
    ]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.filter(result => !result.ok)).toEqual([{ ok: false, reason: 'duplicate' }]);
    expect((await getGuardianState(dbA, user))?.messagesToday).toBe(1);
  });

  it('never lets the cursor skip an incident that commits after a later one', async () => {
    const seen: string[] = [];
    let cursor: string | null = (await listGuardianIncidentsAfter(dbA, null, 200)).nextCursor;
    const poll = async () => {
      const page = await listGuardianIncidentsAfter(dbA, cursor, 200);
      seen.push(...page.items.map(item => item.dedupKey));
      cursor = page.nextCursor;
    };
    const slow = await admin.connect();
    try {
      // The slow writer allocates its row (and sequence value) first but commits last.
      await slow.query('BEGIN');
      await slow.query(`INSERT INTO "${schema}".onboarding_guardian_incidents
        (id, clerk_user_id, source, rule_id, error_class, dedup_key, received_at)
        VALUES ('ginc_${'a'.repeat(32)}', $1, 'vps', 'rule', 'slow', 'cursor_slow', $2)`, [USER, T0.toISOString()]);
      expect(await insertGuardianIncident(dbB, incident('cursor_fast'))).toBe('inserted');
      await poll();
      await slow.query('COMMIT');
    } finally {
      slow.release();
    }
    await poll();
    expect(seen.sort()).toEqual(['cursor_fast', 'cursor_slow']);
  });
});
