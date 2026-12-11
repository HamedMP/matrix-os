import { Kysely, sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MilestoneReport, MilestoneReportResponse } from '../../../packages/contracts/src/growth/index.js';
import {
  bootstrapGrowthMilestones, createMilestoneOutbox, MILESTONE_OUTBOX_MAX_ROWS,
} from '../../../packages/gateway/src/growth/milestone-outbox.js';
import { GrowthPlatformError, type GrowthPlatformClient } from '../../../packages/gateway/src/growth/platform-client.js';
import { createTestPGlite } from '../../helpers/pglite-test-helper.js';
import { createRealCollaborationTestDatabase } from '../collaboration-test-support.js';
import { createScopedPlatformDbs, freeTierPostgresUrl } from '../../platform/free-tier-postgres-helper.js';
import { listOwnerMilestones, recordMilestone } from '../../../packages/platform/src/growth/milestone-repository.js';

/**
 * Gateway milestone outbox (spec 2793 §6, §10, §11) on a real owner database.
 * Faults detected: a retry reported twice, a lost report after a gateway
 * restart, unbounded growth, the celebration listener firing before the
 * platform confirmed, and retrying forever past 24 h.
 */
let clock = new Date('2026-12-08T09:00:00.000Z');
const report = (runRef: string, milestone: MilestoneReport['milestone'] = 'agent_task_completed'): MilestoneReport =>
  ({ milestone, runRef, harness: 'opencode', occurredAt: clock.toISOString(), durationSeconds: 20 });

function platform(answer: (report: MilestoneReport) => MilestoneReportResponse | Error): Pick<GrowthPlatformClient, 'reportMilestone'> & { calls: MilestoneReport[] } {
  const calls: MilestoneReport[] = [];
  return {
    calls,
    async reportMilestone(input) {
      calls.push(input);
      const result = answer(input);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

const ok = (input: MilestoneReport): MilestoneReportResponse =>
  ({ milestone: input.milestone, firstTime: true, activated: input.milestone === 'agent_task_completed', count: 1 });

describe('milestone outbox', () => {
  let db: Kysely<any>;
  let instance: Awaited<ReturnType<typeof createTestPGlite>>;
  beforeEach(async () => {
    clock = new Date('2026-12-08T09:00:00.000Z');
    instance = await createTestPGlite();
    db = new Kysely<any>({ dialect: instance.dialect });
    await bootstrapGrowthMilestones(db);
  });
  afterEach(async () => { await db.destroy(); });

  it('delivers once per (milestone, runRef) and publishes only after the platform confirms', async () => {
    const fake = platform(ok);
    const outbox = createMilestoneOutbox({ db, platform: fake, now: () => clock });
    const heard = vi.fn();
    outbox.onConfirmed(heard);
    await outbox.enqueue(report('tab_1-turn_1'));
    await outbox.enqueue(report('tab_1-turn_1'));
    await outbox.flush();
    await outbox.flush();
    expect(fake.calls).toHaveLength(1);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0]![0]).toMatchObject({ milestone: 'agent_task_completed', activated: true, firstTime: true });
    expect(await outbox.list()).toMatchObject({ pending: 0, milestones: [{ runRef: 'tab_1-turn_1' }] });
    await outbox.close();
  });

  it('keeps reports while the platform is down and delivers them after a restart', async () => {
    const down = platform(() => new GrowthPlatformError('unavailable'));
    const first = createMilestoneOutbox({ db, platform: down, now: () => clock });
    const heard = vi.fn();
    first.onConfirmed(heard);
    await first.enqueue(report('tab_2-turn_1'));
    await first.flush();
    expect(heard).not.toHaveBeenCalled();
    expect((await first.list()).pending).toBe(1);
    await first.close();
    clock = new Date(clock.getTime() + 60_000);
    const up = platform(ok);
    const restarted = createMilestoneOutbox({ db, platform: up, now: () => clock });
    expect(await restarted.flush()).toBe(1);
    expect(up.calls).toHaveLength(1);
    await restarted.close();
  });

  it('backs off between attempts and abandons a report after 24 h', async () => {
    const down = platform(() => new GrowthPlatformError('unavailable'));
    const outbox = createMilestoneOutbox({ db, platform: down, now: () => clock });
    await outbox.enqueue(report('tab_3-turn_1'));
    await outbox.flush();
    await outbox.flush();
    expect(down.calls).toHaveLength(1);
    clock = new Date(clock.getTime() + 25 * 3_600_000);
    await outbox.flush();
    expect((await outbox.list()).pending).toBe(0);
    clock = new Date(clock.getTime() + 10 * 3_600_000);
    await outbox.flush();
    // Abandoned before any further attempt.
    expect(down.calls).toHaveLength(1);
    await outbox.close();
  });

  it('abandons reports older than 24 h before delivery, even with no platform client', async () => {
    const outbox = createMilestoneOutbox({ db, platform: undefined, now: () => clock });
    await outbox.enqueue(report('stale_1'));
    await outbox.flush();
    clock = new Date(clock.getTime() + 25 * 3_600_000);
    await outbox.flush();
    expect((await outbox.list()).pending).toBe(0);
    const up = platform(ok);
    const later = createMilestoneOutbox({ db, platform: up, now: () => clock });
    await later.flush();
    expect(up.calls).toHaveLength(0);
    await outbox.close();
    await later.close();
  });

  it('holds at most 256 rows and keeps a confirmed activation and a pending completed task', async () => {
    const outbox = createMilestoneOutbox({ db, platform: undefined, now: () => clock });
    await outbox.enqueue(report('confirmed_activation'));
    await db.updateTable('growth_milestone_outbox')
      .set({ confirmed_at: clock.toISOString(), activated: true }).where('run_ref', '=', 'confirmed_activation').execute();
    await outbox.enqueue(report('keep_me'));
    for (let index = 0; index < MILESTONE_OUTBOX_MAX_ROWS + 20; index += 1) {
      clock = new Date(clock.getTime() + 1_000);
      await outbox.enqueue(report(`day_${index}`, 'active_day'));
    }
    const rows = await db.selectFrom('growth_milestone_outbox').select(['run_ref']).execute();
    expect(rows.length).toBe(MILESTONE_OUTBOX_MAX_ROWS);
    expect(rows.some((row) => row.run_ref === 'keep_me')).toBe(true);
    expect(rows.some((row) => row.run_ref === 'confirmed_activation')).toBe(true);
    await outbox.close();
  });
});

it.skipIf(!freeTierPostgresUrl)('delivers both UTC days for a reused active-day run reference', async () => {
  const gateway = await createRealCollaborationTestDatabase();
  const platformDb = await createScopedPlatformDbs('growth_outbox_days', 1);
  const [db] = platformDb.pools;
  const clerkUserId = 'user_multiday';
  const before = new Date('2026-12-08T23:59:59Z');
  const after = new Date('2026-12-09T00:00:01Z');
  try {
    await bootstrapGrowthMilestones(gateway.db);
    const first = createMilestoneOutbox({ db: gateway.db, platform: undefined, now: () => before });
    const activity = { milestone: 'active_day', runRef: 'same-turn', occurredAt: before.toISOString() } as const;
    await first.enqueue(activity);
    await first.close();
    // Recreate the legacy key with an existing pending row, as on a gateway upgrade.
    await sql`ALTER TABLE growth_milestone_outbox DROP CONSTRAINT growth_milestone_outbox_pkey,
      DROP COLUMN dedupe_day, ADD PRIMARY KEY (milestone, run_ref)`.execute(gateway.db);
    await bootstrapGrowthMilestones(gateway.db);
    const next = createMilestoneOutbox({ db: gateway.db, platform: undefined, now: () => after });
    await next.enqueue({ ...activity, occurredAt: after.toISOString() });
    await next.enqueue({ ...activity, occurredAt: after.toISOString() });
    expect(await next.list()).toMatchObject({ pending: 2 });
    await next.close();
    const observed = vi.fn(async (report: MilestoneReport) => {
      const reportedAt = new Date(report.occurredAt);
      const result = await recordMilestone(db!, { ...report, clerkUserId, at: reportedAt, reportedAt });
      return { ...result, milestone: report.milestone };
    });
    const resumed = createMilestoneOutbox({ db: gateway.db, now: () => after, platform: {
      reportMilestone: observed,
    } });
    try {
      const delivered = await resumed.flush();
      expect(observed.mock.calls.map(([report]) => report.occurredAt)).toEqual([before.toISOString(), after.toISOString()]);
      expect(delivered).toBe(2);
      expect(await resumed.list()).toMatchObject({ pending: 0 });
      expect(await listOwnerMilestones(db!, clerkUserId)).toMatchObject([{ milestone: 'active_day', count: 2 }]);
    } finally {
      await resumed.close();
    }
  } finally {
    await platformDb.close();
    await gateway.destroy();
  }
});

it.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)('evicts abandoned completions before dropping fresh activity', async () => {
  const fixture = await createRealCollaborationTestDatabase();
  const { db } = fixture;
  const at = new Date();
  const outbox = createMilestoneOutbox({ db, platform: undefined, now: () => at });
  try {
    await bootstrapGrowthMilestones(db);
    await sql`INSERT INTO growth_milestone_outbox (milestone, run_ref, occurred_at, failed_at)
      SELECT 'agent_task_completed', 'abandoned_' || n, ${at}::timestamptz, ${at}::timestamptz
      FROM generate_series(1, ${MILESTONE_OUTBOX_MAX_ROWS}) n`.execute(db);

    await outbox.enqueue({ milestone: 'active_day', runRef: 'fresh-day', occurredAt: at.toISOString() });
    await outbox.flush();

    expect(await outbox.list()).toMatchObject({ pending: 1 });
    const { rows } = await sql<{ total: string; failed: string }>`
      SELECT count(*) AS total, count(failed_at) AS failed FROM growth_milestone_outbox
    `.execute(db);
    expect(Number(rows[0]!.total)).toBe(MILESTONE_OUTBOX_MAX_ROWS);
    expect(Number(rows[0]!.failed)).toBe(MILESTONE_OUTBOX_MAX_ROWS - 1);
  } finally {
    await outbox.close();
    await fixture.destroy();
  }
});

it.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)('keeps the cap across two database connections at 255 rows', async () => {
  const fixture = await createRealCollaborationTestDatabase();
  const { db } = fixture;
  try {
    await bootstrapGrowthMilestones(db);
    await sql`INSERT INTO growth_milestone_outbox (milestone, run_ref, occurred_at)
      SELECT 'active_day', 'seed_' || n, now() FROM generate_series(1, ${MILESTONE_OUTBOX_MAX_ROWS - 1}) n`.execute(db);
    // Both unlocked writers can finish their trim, but neither can commit
    // until the test releases this separate gate.
    await sql`
      CREATE FUNCTION growth_test_wait_to_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock_shared(hashtextextended('growth-test-commit:' || current_schema(), 0));
        RETURN NEW;
      END $$
    `.execute(db);
    await sql`
      CREATE CONSTRAINT TRIGGER growth_test_commit_gate AFTER INSERT ON growth_milestone_outbox
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION growth_test_wait_to_commit()
    `.execute(db);

    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const blocker = db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended('growth-test-commit:' || current_schema(), 0))`.execute(trx);
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const connect = (runRef: string) => {
      const pid = Promise.withResolvers<number>();
      const result = db.connection().execute(async (connection) => {
        const backend = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(connection);
        pid.resolve(backend.rows[0]!.pid);
        const outbox = createMilestoneOutbox({ db: connection, platform: undefined, now: () => new Date() });
        try { await outbox.enqueue(report(runRef, 'active_day')); }
        finally { await outbox.close(); }
      });
      return { pid: pid.promise, result };
    };
    const a = connect('writer_a');
    const b = connect('writer_b');
    const completed = Promise.allSettled([a.result, b.result]);
    try {
      const [pidA, pidB] = await Promise.all([a.pid, b.pid]);
      expect(pidA).not.toBe(pidB);
      await vi.waitFor(async () => {
        const { rows } = await sql<{ pid: number }>`
          SELECT DISTINCT pid FROM pg_locks WHERE NOT granted AND locktype = 'advisory'
          AND pid IN (${pidA}, ${pidB})
        `.execute(db);
        expect(rows).toHaveLength(2);
      }, { timeout: 1_500 });
    } finally {
      release.resolve();
      await blocker;
      await completed;
    }
    expect((await completed).map(result => result.status)).toEqual(['fulfilled', 'fulfilled']);
    const { rows } = await sql<{ count: string }>`SELECT count(*) FROM growth_milestone_outbox`.execute(db);
    expect(Number(rows[0]!.count)).toBe(MILESTONE_OUTBOX_MAX_ROWS);
  } finally {
    await fixture.destroy();
  }
});

it.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)('keeps a leased first activation through queue pressure and a second flush', async () => {
  const fixture = await createRealCollaborationTestDatabase();
  const { db } = fixture;
  const at = new Date();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const delivery = vi.fn(async (input: MilestoneReport) => {
    entered.resolve();
    await resume.promise;
    return ok(input);
  });
  const first = createMilestoneOutbox({ db, platform: { reportMilestone: delivery }, now: () => at });
  const secondPlatform = platform(ok);
  const second = createMilestoneOutbox({ db, platform: secondPlatform, now: () => at });
  try {
    await bootstrapGrowthMilestones(db);
    await sql`INSERT INTO growth_milestone_outbox (milestone, run_ref, occurred_at, created_at, next_at)
      SELECT 'agent_task_completed', 'seed_' || n, ${at}::timestamptz,
        ${at}::timestamptz - interval '1 minute', ${at}::timestamptz + interval '1 minute'
      FROM generate_series(1, ${MILESTONE_OUTBOX_MAX_ROWS - 1}) n`.execute(db);
    await sql`INSERT INTO growth_milestone_outbox (milestone, run_ref, occurred_at, created_at, next_at)
      VALUES ('agent_task_completed', 'first', ${at}::timestamptz, ${at}::timestamptz - interval '2 minutes', ${at}::timestamptz)`.execute(db);
    const confirmed = vi.fn();
    first.onConfirmed(confirmed);
    const inFlight = first.flush();
    await entered.promise;
    try {
      await second.enqueue(report('extra'));
      await second.flush();
    } finally {
      resume.resolve();
    }
    expect(await inFlight).toBe(1);
    expect(secondPlatform.calls.map(({ runRef }) => runRef)).not.toContain('first');
    expect(confirmed).toHaveBeenCalledWith(expect.objectContaining({ runRef: 'first', firstTime: true, activated: true }));
    expect((await first.list()).milestones).toContainEqual(expect.objectContaining({ runRef: 'first', activated: true }));
  } finally {
    resume.resolve();
    await first.close();
    await second.close();
    await fixture.destroy();
  }
});
