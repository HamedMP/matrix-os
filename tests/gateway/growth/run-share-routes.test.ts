import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunSharePreviewSchema, type RunShareSnapshot } from '../../../packages/contracts/src/growth/index.js';
import { registerGrowth, type GatewayGrowth } from '../../../packages/gateway/src/growth/register.js';
import type { GrowthPlatformClient } from '../../../packages/gateway/src/growth/platform-client.js';
import { AUTH_CONTEXT_READY_CONTEXT_KEY, PLATFORM_USER_ID_CONTEXT_KEY } from '../../../packages/gateway/src/request-principal.js';
import { createTestPGlite } from '../../helpers/pglite-test-helper.js';

/**
 * "Share what it did" on the gateway (spec 2793 R-SHR-1, R-SHR-2). Faults
 * detected: a preview that leaks a path, repository, git author or email; a
 * publish that sends anything other than the reviewed snapshot minus removed
 * steps; publishing without a preview; and Gmail material shared.
 */
const HISTORY = [
  '● Ran bun run test -- refunds in /home/ava/projects/billing-api',
  '  L 1 failed: expected 200, got 500',
  '● Fixed null customer in refunds.ts (author Ava Lee <ava@example.com>)',
  '  L 48 passed',
  '✓ Done in 4 min · 2 files changed',
].join('\n');

describe('run share gateway routes', () => {
  let db: Kysely<any>;
  let growth: GatewayGrowth;
  const analytics = { capture: vi.fn() };
  let home: string;
  let history = HISTORY;
  const stored: Array<{ snapshot: RunShareSnapshot; showName: boolean }> = [];
  const platform: GrowthPlatformClient = {
    reportMilestone: vi.fn(async (report) => ({ milestone: report.milestone, firstTime: true, activated: false, count: 1 })),
    storeRunShare: vi.fn(async (share) => { stored.push(share); return { id: 'opencode-finished-a-task-Ab3dE6gH9k', url: 'https://matrix.page/s/opencode-finished-a-task-Ab3dE6gH9k' }; }),
    revokeRunShare: vi.fn(async () => true),
  };

  beforeEach(async () => {
    history = HISTORY;
    stored.length = 0;
    home = await mkdtemp(join(tmpdir(), 'ws16-share-'));
    await mkdir(join(home, 'projects', 'billing-api'), { recursive: true });
    await writeFile(join(home, '.gitconfig'), '[user]\n  name = Ava Lee\n  email = ava@example.com\n');
    db = new Kysely<any>({ dialect: (await createTestPGlite()).dialect });
  });
  afterEach(async () => {
    analytics.capture.mockClear(); await growth?.close(); await db.destroy(); await rm(home, { recursive: true, force: true }); });

  async function app() {
    const hono = new Hono();
    hono.use('*', async (c, next) => {
      c.set(AUTH_CONTEXT_READY_CONTEXT_KEY as never, true as never);
      c.set(PLATFORM_USER_ID_CONTEXT_KEY as never, 'user_ava' as never);
      await next();
    });
    const verbs = { read: vi.fn(async () => ({ screen: '', history, lines: 5 })) };
    growth = await registerGrowth({
      app: hono, db, env: { MATRIX_FLAGS: 'all' }, platform, ownerIds: ['user_ava'], homePath: home, log: () => {}, analytics: () => analytics,
      terminals: { events: { subscribe: () => ({ touch() {}, close() {}, markSeen: () => false }) }, status: {}, inputActivity: { lastInputAt: () => undefined }, verbs } as never,
    });
    await growth.milestones!.enqueue({ milestone: 'agent_task_completed', runRef: 'main_tab-1-t1', harness: 'opencode',
      occurredAt: new Date().toISOString(), durationSeconds: 240 }, { workspaceId: 'main', tabId: 'tab-1' });
    return hono;
  }

  it('previews a scrubbed snapshot and publishes exactly the reviewed one minus removed steps', async () => {
    const hono = await app();
    const preview = RunSharePreviewSchema.parse(await (await hono.request('/api/agent-runs/main_tab-1-t1/share', { method: 'POST' })).json());
    const text = JSON.stringify(preview.snapshot);
    expect(text).not.toMatch(/\/home\/ava|billing-api|Ava Lee|ava@example\.com/);
    expect(preview.snapshot).toMatchObject({ harness: 'opencode', durationSeconds: 240, tests: { passed: 48, failed: 0 }, filesChanged: 2 });
    expect(preview.snapshot.removals).toMatchObject({ path: 1, name: 1, email: 1 });
    const published = await hono.request('/api/agent-runs/main_tab-1-t1/share/publish', {
      method: 'POST', body: JSON.stringify({ removeSteps: [0], showName: false }), headers: { 'content-type': 'application/json' },
    });
    expect(published.status).toBe(201);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.snapshot.steps).toEqual(preview.snapshot.steps.slice(1));
    expect(stored[0]!.showName).toBe(false);
    // Product analytics: enums, counts and booleans only (no ids, titles or content).
    expect(analytics.capture.mock.calls).toEqual([['matrix_run_share_published', {
      harness: 'opencode', steps: preview.snapshot.steps.length - 1, steps_removed: 1, show_name: false,
    }]]);
  });

  it('refuses to publish without a preview and refuses Gmail material', async () => {
    const hono = await app();
    expect((await hono.request('/api/agent-runs/main_tab-1-t1/share/publish', {
      method: 'POST', body: JSON.stringify({ removeSteps: [], showName: false }), headers: { 'content-type': 'application/json' },
    })).status).toBe(404);
    history = '● Summarised 12 Gmail threads\n● Drafted replies';
    expect((await hono.request('/api/agent-runs/main_tab-1-t1/share', { method: 'POST' })).status).toBe(403);
    expect(stored).toHaveLength(0);
  });

  it('validates run refs and share ids, and revokes through the platform', async () => {
    const hono = await app();
    expect((await hono.request('/api/agent-runs/..%2Fx/share', { method: 'POST' })).status).toBe(400);
    expect((await hono.request('/api/run-shares/not-an-id', { method: 'DELETE' })).status).toBe(404);
    expect((await hono.request('/api/run-shares/opencode-finished-a-task-Ab3dE6gH9k', { method: 'DELETE' })).status).toBe(204);
  });
});
