import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { logEvent } from '../../packages/platform/src/structured-log.js';
import { loadJourney } from '../../packages/platform/src/journey.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import { AccountDeletionRepository } from '../../packages/platform/src/account-deletion/repository.js';

const NOW = new Date('2026-06-11T12:00:00.000Z');
const APP_ORIGIN = 'https://app.matrix-os.com';

let writeSpy: MockInstance<typeof process.stdout.write>;

function captured(): Array<Record<string, unknown>> {
  return writeSpy.mock.calls.map(([chunk]) => {
    const text = String(chunk);
    expect(text.endsWith('\n')).toBe(true);
    return JSON.parse(text) as Record<string, unknown>;
  });
}

beforeEach(() => {
  writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

afterEach(() => {
  writeSpy.mockRestore();
});

describe('platform/structured-log logEvent', () => {
  it('writes exactly one JSON line with severity, event, message and fields', () => {
    logEvent('WARNING', 'billing.checkout_failed', { clerkUserId: 'user_1', handle: 'alice', attempt: 2, retry: true });
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(captured()[0]).toEqual({
      severity: 'WARNING',
      event: 'billing.checkout_failed',
      message: 'billing.checkout_failed',
      clerkUserId: 'user_1',
      handle: 'alice',
      attempt: 2,
      retry: true,
    });
  });

  it('drops banned keys case-insensitively and omits undefined values', () => {
    logEvent('INFO', 'x.y', {
      clerkUserId: 'user_1',
      token: 't', secret: 's', authorization: 'a', email: 'e@example.com', body: 'b',
      Token: 'T', EMAIL: 'E', requestId: undefined,
    });
    const line = captured()[0];
    expect(line).toEqual({ severity: 'INFO', event: 'x.y', message: 'x.y', clerkUserId: 'user_1' });
  });

  it('does not let fields override severity, event or message', () => {
    logEvent('ERROR', 'a.b', { severity: 'DEBUG', event: 'journey.fake', message: 'other' });
    expect(captured()[0]).toEqual({ severity: 'ERROR', event: 'a.b', message: 'a.b' });
  });

  it('truncates long strings, including the event, to 200 characters', () => {
    logEvent('INFO', 'e'.repeat(300), { detail: 'x'.repeat(500) });
    const line = captured()[0];
    expect((line.detail as string).length).toBe(200);
    expect((line.event as string).length).toBe(200);
    expect((line.message as string).length).toBe(200);
  });

  it('never throws when a value cannot be serialized and writes a fallback line', () => {
    expect(() => logEvent('ERROR', 'a.b', { clerkUserId: 'user_1', bad: 10n as unknown as number })).not.toThrow();
    const line = captured()[0];
    expect(line).toMatchObject({ severity: 'ERROR', event: 'a.b', message: 'a.b', clerkUserId: 'user_1', logError: 'TypeError' });
    expect(line.bad).toBeUndefined();
  });

  it('never throws when stdout itself fails', () => {
    writeSpy.mockImplementation(() => { throw new Error('EPIPE'); });
    expect(() => logEvent('INFO', 'a.b', {})).not.toThrow();
  });
});

describe('platform/structured-log journey.phase', () => {
  let db: PlatformDB;
  beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('emits journey.phase once per real transition with from/to and the user', async () => {
    await loadJourney('user_phase', { db, now: () => NOW, maxProvisionAttempts: 3, appOrigin: APP_ORIGIN });
    await loadJourney('user_phase', { db, now: () => NOW, maxProvisionAttempts: 3, appOrigin: APP_ORIGIN });
    const phaseLines = captured().filter((l) => l.event === 'journey.phase');
    expect(phaseLines).toHaveLength(1);
    expect(phaseLines[0]).toMatchObject({
      severity: 'INFO',
      event: 'journey.phase',
      clerkUserId: 'user_phase',
      to: 'plan_required',
      phase: 'plan_required',
    });
    expect(phaseLines[0]).not.toHaveProperty('from');
  });

  it('does not emit journey.phase when account deletion blocks the event write', async () => {
    vi.stubEnv('ACCOUNT_DELETION_SECRET', 's'.repeat(32));
    try {
      const repo = new AccountDeletionRepository(db.kysely, { secret: 's'.repeat(32) });
      await repo.accept({ clerkUserId: 'user_leaving', appleTokens: [] }, true);
      await db.executor.updateTable('account_deletion_jobs').set({ status: 'processing', next_step: 6 }).execute();
      await loadJourney('user_leaving', { db, now: () => NOW, maxProvisionAttempts: 3, appOrigin: APP_ORIGIN });
      expect(captured().filter((l) => l.event === 'journey.phase')).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
