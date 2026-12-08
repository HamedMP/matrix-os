import { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MilestoneReport, MilestoneReportResponse } from '../../../packages/contracts/src/growth/index.js';
import {
  bootstrapGrowthMilestones, createMilestoneOutbox, MILESTONE_OUTBOX_MAX_ROWS,
} from '../../../packages/gateway/src/growth/milestone-outbox.js';
import { GrowthPlatformError, type GrowthPlatformClient } from '../../../packages/gateway/src/growth/platform-client.js';
import { createTestPGlite } from '../../helpers/pglite-test-helper.js';

/**
 * Gateway milestone outbox (spec 2793 §6, §10, §11) on a real owner database.
 * Faults detected: a retry reported twice, a lost report after a gateway
 * restart, unbounded growth, the celebration listener firing before the
 * platform confirmed, and retrying forever past 24 h.
 */
let clock = new Date('2026-12-08T09:00:00.000Z');
const report = (runRef: string, milestone: MilestoneReport['milestone'] = 'agent_task_completed'): MilestoneReport =>
  ({ milestone, runRef, harness: 'opencode', occurredAt: clock.toISOString(), durationSeconds: 20 });

function platform(answer: (report: MilestoneReport) => MilestoneReportResponse | Error): GrowthPlatformClient & { calls: MilestoneReport[] } {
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

  it('holds at most 256 rows and drops a pending completed task last', async () => {
    const outbox = createMilestoneOutbox({ db, platform: undefined, now: () => clock });
    await outbox.enqueue(report('keep_me'));
    for (let index = 0; index < MILESTONE_OUTBOX_MAX_ROWS + 20; index += 1) {
      clock = new Date(clock.getTime() + 1_000);
      await outbox.enqueue(report(`day_${index}`, 'active_day'));
    }
    const rows = await db.selectFrom('growth_milestone_outbox').select(['run_ref']).execute();
    expect(rows.length).toBe(MILESTONE_OUTBOX_MAX_ROWS);
    expect(rows.some((row) => row.run_ref === 'keep_me')).toBe(true);
    await outbox.close();
  });
});
