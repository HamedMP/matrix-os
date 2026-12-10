import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunSharePreviewSchema, type RunSharePublished, type RunShareSnapshot } from '../../../packages/contracts/src/growth/index.js';
import { registerGrowth, type GatewayGrowth, type RegisterGrowthOptions } from '../../../packages/gateway/src/growth/register.js';
import type { GrowthPlatformClient } from '../../../packages/gateway/src/growth/platform-client.js';
import { createAppOsDispatch } from '../../../packages/gateway/src/app-os/dispatch.js';
import { createAppOsOwnerResolver } from '../../../packages/gateway/src/app-os/owner.js';
import { createGatewayHostFeatureGate } from '../../../packages/gateway/src/public-api/feature-gate.js';
import { createOperationHandlerLookup } from '../../../packages/gateway/src/public-api/operation-handlers.js';
import { createPublicApiRoutes } from '../../../packages/gateway/src/public-api/routes.js';
import { AUTH_CONTEXT_READY_CONTEXT_KEY, markDelegatedRunPrincipal, PLATFORM_USER_ID_CONTEXT_KEY } from '../../../packages/gateway/src/request-principal.js';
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
  const ownerLink = {
    kind: 'run_page', id: 'opencode-finished-a-task-Ab3dE6gH9k', title: 'Reviewed run',
    access: 'Anyone with the link', expiresAt: null, views: 7,
  } as const;
  const listRunShares = vi.fn(async () => ({ links: [ownerLink] }));
  const storeRunShare = vi.fn(async (share: { snapshot: RunShareSnapshot; showName: boolean }) => {
    stored.push(share);
    return { id: ownerLink.id, url: 'https://matrix.page/s/' + ownerLink.id };
  });
  const platform: GrowthPlatformClient = {
    reportMilestone: vi.fn(async (report) => ({ milestone: report.milestone, firstTime: true, activated: false, count: 1 })),
    storeRunShare,
    revokeRunShare: vi.fn(async () => true),
    listRunShares,
  };

  beforeEach(async () => {
    history = HISTORY;
    stored.length = 0;
    storeRunShare.mockClear();
    listRunShares.mockClear();
    home = await mkdtemp(join(tmpdir(), 'ws16-share-'));
    await mkdir(join(home, 'projects', 'billing-api'), { recursive: true });
    await writeFile(join(home, '.gitconfig'), '[user]\n  name = Ava Lee\n  email = ava@example.com\n');
    db = new Kysely<any>({ dialect: (await createTestPGlite()).dialect });
  });
  afterEach(async () => {
    analytics.capture.mockClear(); await growth?.close(); await db.destroy(); await rm(home, { recursive: true, force: true }); });

  async function app(featureGate?: RegisterGrowthOptions['featureGate']) {
    const hono = new Hono();
    hono.use('*', async (c, next) => {
      c.set(AUTH_CONTEXT_READY_CONTEXT_KEY as never, true as never);
      c.set(PLATFORM_USER_ID_CONTEXT_KEY as never, (c.req.header('x-fixture-owner') ?? 'user_ava') as never);
      if (c.req.header('x-fixture-delegated')) markDelegatedRunPrincipal(c);
      await next();
    });
    const verbs = { read: vi.fn(async () => ({ screen: '', history, lines: 5 })) };
    growth = await registerGrowth({
      app: hono, db, env: { MATRIX_FLAGS: 'all' }, platform, ownerIds: ['user_ava'], homePath: home, log: () => {}, analytics: () => analytics,
      featureGate,
      terminals: { events: { subscribe: () => ({ touch() {}, close() {}, markSeen: () => false }) }, status: {}, inputActivity: { lastInputAt: () => undefined }, verbs } as never,
    });
    await growth.milestones!.enqueue({ milestone: 'agent_task_completed', runRef: 'main_tab-1-t1', harness: 'opencode',
      occurredAt: new Date().toISOString(), durationSeconds: 240 }, { workspaceId: 'main', tabId: 'tab-1' });
    return hono;
  }

  function mountPublicApi(hono: Hono) {
    const env = { NODE_ENV: 'test', MATRIX_FLAGS: 'all', MATRIX_USER_ID: 'user_ava' };
    const gate = createGatewayHostFeatureGate(env);
    const handlers = createOperationHandlerLookup({ isEnabled: flag => gate.isEnabled(flag) });
    const api = createPublicApiRoutes({
      dispatch: createAppOsDispatch({ terminal: null, terminalOwnerIds: [], operationHandler: handlers }),
      gate, ownerIds: ['user_ava'], resolveOwner: createAppOsOwnerResolver(env),
    });
    hono.route('/api/v1', api.routes);
    return { api, handlers };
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

  it('refuses a legacy publish when a different preview has replaced the one the owner reviewed', async () => {
    const hono = await app();
    const reviewPath = '/api/agent-runs/main_tab-1-t1/share';
    const first = RunSharePreviewSchema.parse(await (await hono.request(reviewPath, { method: 'POST' })).json());
    history = '● Changed the checkout message\n✓ Done in 4 min · 1 file changed';
    const second = RunSharePreviewSchema.parse(await (await hono.request(reviewPath, { method: 'POST' })).json());
    expect(second.snapshot.steps).not.toEqual(first.snapshot.steps);

    const publish = await hono.request(reviewPath + '/publish', {
      method: 'POST', body: JSON.stringify({ removeSteps: [], showName: false }), headers: { 'content-type': 'application/json' },
    });
    expect(publish.status).toBe(409);
    expect(storeRunShare).not.toHaveBeenCalled();
  });

  it('allows only one publish while the same review is being stored', async () => {
    const hono = await app();
    const reviewPath = '/api/agent-runs/main_tab-1-t1/share';
    expect((await hono.request(reviewPath, { method: 'POST' })).status).toBe(200);
    let start!: () => void;
    let finish!: (share: RunSharePublished) => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const pending = new Promise<RunSharePublished>(resolve => { finish = resolve; });
    storeRunShare.mockImplementationOnce(async () => {
      start();
      return pending;
    });
    const publish = () => hono.request(reviewPath + '/publish', {
      method: 'POST', body: JSON.stringify({ removeSteps: [], showName: false }), headers: { 'content-type': 'application/json' },
    });
    const first = publish();
    try {
      await started;
      expect((await publish()).status).toBe(409);
      expect(storeRunShare).toHaveBeenCalledTimes(1);
    } finally {
      finish({ id: ownerLink.id, url: 'https://matrix.page/s/' + ownerLink.id });
      expect((await first).status).toBe(201);
    }
  });

  it('binds SDK publish to the exact reviewed snapshot on this computer', async () => {
    const hono = await app();
    const { api } = mountPublicApi(hono);
    const runRef = 'main_tab-1-t1';
    const call = (action: 'preview' | 'publish', body: unknown) => hono.request('/api/v1/growth.runShares.' + action, {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
    });
    try {
      const oldPreview = await call('preview', { runRef });
      expect(oldPreview.status).toBe(200);
      const { result: oldReview } = await oldPreview.json();

      history = '● Changed the checkout message\n✓ Done in 4 min · 1 file changed';
      const currentPreview = await call('preview', { runRef });
      expect(currentPreview.status).toBe(200);
      const { result: currentReview } = await currentPreview.json();
      expect(currentReview.snapshot.steps).not.toEqual(oldReview.snapshot.steps);
      expect(currentReview.reviewId).not.toBe(oldReview.reviewId);

      const choices = { runRef, removeSteps: [0], showName: false };
      expect((await call('publish', { ...choices, reviewId: oldReview.reviewId })).status).toBe(409);
      expect(storeRunShare).not.toHaveBeenCalled();
      expect((await call('publish', { ...choices, reviewId: currentReview.reviewId })).status).toBe(200);
      expect(stored.map(item => item.snapshot.steps)).toEqual([currentReview.snapshot.steps.slice(1)]);
      expect((await call('publish', { ...choices, reviewId: currentReview.reviewId })).status).toBe(404);
      expect(storeRunShare).toHaveBeenCalledTimes(1);
    } finally {
      api.closeStreams();
    }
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

  it('lists and revokes through the mounted SDK route for an owner session only', async () => {
    const hono = await app();
    const { api, handlers } = mountPublicApi(hono);
    try {
      const call = (action: string, input: unknown, headers: Record<string, string> = {}) => hono.request('/api/v1/growth.runShares.' + action, {
        method: 'POST', body: JSON.stringify(input), headers: { 'content-type': 'application/json', ...headers },
      });
      expect((await call('list', {}, { 'x-fixture-delegated': '1' })).status).toBe(403);
      expect((await call('list', {}, { 'x-fixture-owner': 'user_other' })).status).toBe(403);
      expect(listRunShares).not.toHaveBeenCalled();
      const listed = await call('list', {});
      expect(listed.status).toBe(200);
      expect(await listed.json()).toEqual({ ok: true, result: { links: [ownerLink] } });
      expect(listRunShares).toHaveBeenCalledWith(expect.any(AbortSignal));
      expect((await call('revoke', { id: 'invalid' })).status).toBe(400);
      expect(await (await call('revoke', { id: ownerLink.id })).json()).toEqual({ ok: true, result: { revoked: true } });
      for (const source of ['api-token', 'configured-container', 'dev-default'] as const) {
        expect(await handlers('growth.runShares.list')!({ userId: 'user_ava', source }, {}, undefined))
          .toMatchObject({ ok: false, error: { code: 'denied' } });
      }
      expect(await handlers('growth.runShares.list')!({ userId: 'user_ava', source: 'platform-verified' }, {}, {
        binding: 'view', identity: 'fixture',
      })).toMatchObject({ ok: false, error: { code: 'denied' } });
      expect(listRunShares).toHaveBeenCalledTimes(1);
    } finally {
      api.closeStreams();
    }
  });

  it('lets only the selected runtime owner probe the live growth gate through the SDK route', async () => {
    let enabled = false;
    const hono = await app(() => ({ isEnabled: async flag => flag === 'studio_v2_growth' && enabled }));
    const { api } = mountPublicApi(hono);
    const read = (headers: Record<string, string> = {}) => hono.request('/api/v1/growth.availability.get', {
      method: 'POST', body: '{}', headers: { 'content-type': 'application/json', ...headers },
    });
    try {
      expect((await read()).status).toBe(503);
      enabled = true;
      const owner = await read();
      expect(owner.status).toBe(200);
      expect(await owner.json()).toEqual({ ok: true, result: { enabled: true, exportImports: false } });
      expect((await read({ 'x-fixture-delegated': '1' })).status).toBe(403);
      expect((await read({ 'x-fixture-owner': 'user_other' })).status).toBe(403);
      await growth.close();
      expect((await read()).status).toBe(503);
    } finally {
      api.closeStreams();
    }
  });
});
