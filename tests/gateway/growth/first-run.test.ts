import { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootstrapFirstRun, createFirstRunService, firstRunArgv } from '../../../packages/gateway/src/growth/first-run.js';
import type { GrowthPlatformClient } from '../../../packages/gateway/src/growth/platform-client.js';
import { createTestPGlite } from '../../helpers/pglite-test-helper.js';

/**
 * 81.4 eligibility and Start on the gateway (spec 2793 R-FR-1, R-FR-2,
 * R-FR-4, R-FR-5). Faults detected: the card on an own or paid machine, after
 * activation, after dismiss, or when the platform state is unknown; a dismiss
 * that does not survive; and a Start that runs anything but the fixed harness
 * command in a visible tab.
 */
describe('first-run service', () => {
  let db: Kysely<any>;
  beforeEach(async () => {
    db = new Kysely<any>({ dialect: (await createTestPGlite()).dialect });
    await bootstrapFirstRun(db);
  });
  afterEach(async () => { await db.destroy(); });

  const platform = (state: { free: boolean; activated: boolean } | Error): GrowthPlatformClient => ({
    reportMilestone: vi.fn(),
    runtimeState: vi.fn(async () => { if (state instanceof Error) throw state; return state; }),
  });

  it('is visible only on a free, not activated, not dismissed computer', async () => {
    const service = (state: { free: boolean; activated: boolean } | Error) =>
      createFirstRunService({ db, platform: platform(state), run: undefined, homePath: '/home', sleepAfterMinutes: 360 });
    expect(await service({ free: true, activated: false }).state('user_a')).toEqual({ visible: true, sleepAfterMinutes: 360 });
    expect(await service({ free: false, activated: false }).state('user_a')).toEqual({ visible: false, reason: 'not_free' });
    expect(await service({ free: true, activated: true }).state('user_a')).toEqual({ visible: false, reason: 'activated' });
    expect(await service(new Error('down')).state('user_a')).toEqual({ visible: false, reason: 'unknown' });
    const free = service({ free: true, activated: false });
    await free.dismiss('user_a');
    expect(await free.state('user_a')).toEqual({ visible: false, reason: 'dismissed' });
    const afterRestart = service({ free: true, activated: false });
    expect(await afterRestart.state('user_a')).toEqual({ visible: false, reason: 'dismissed' });
    await afterRestart.reopen('user_a');
    expect((await afterRestart.state('user_a')).visible).toBe(true);
  });

  it('starts the fixed harness command in a visible tab, installing it first when missing', async () => {
    const run = vi.fn(async () => ({ ref: { workspaceId: 'main', tabId: 't9' } }));
    const service = createFirstRunService({ db, platform: platform({ free: true, activated: false }), run, homePath: '/home/matrix/home' });
    expect(await service.start('opencode')).toEqual({ workspaceId: 'main', tabId: 't9' });
    expect(run).toHaveBeenCalledWith({ name: 'OpenCode', cwd: '/home/matrix/home', argv: firstRunArgv('opencode') });
    expect(firstRunArgv('codex')[2]).toBe('command -v codex >/dev/null 2>&1 || npm install -g --prefix "${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}" @openai/codex; exec codex');
  });
});
