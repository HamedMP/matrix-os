import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import type { RunShareSnapshot } from '../../../packages/contracts/src/growth/index.js';
import { createRunShareRoutes, storeRunShare } from '../../../packages/platform/src/growth/run-shares.js';
import { buildPlatformRuntimeVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * Public run share pages (spec 2793 R-SHR-3, R-SHR-4, §8). Faults detected:
 * a page that runs script or is indexed by default, a cached page surviving a
 * revoke, an owner past 50 active shares, an oversized snapshot, a store
 * without the runtime bearer, and the byline leaking a name when "Show my
 * name" is off.
 */
const SECRET = 's'.repeat(40);
const EDGE = 'e'.repeat(40);
const T0 = new Date('2026-12-07T09:00:00.000Z');
const SNAPSHOT: RunShareSnapshot = {
  title: 'OpenCode finished a task', harness: 'opencode', outcome: 'completed', durationSeconds: 240,
  steps: ['Ran bun run test -- refunds', 'Fixed null customer in [file path removed]', '48 passed <script>alert(1)</script>'],
  tests: { passed: 48, failed: 0 }, filesChanged: 2,
  removals: { path: 3, repository: 1, name: 2, email: 0, token: 0, host: 0, ip: 0 },
};

describe('run share pages', () => {
  let db: PlatformDB;
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await insertUserMachine(db, { machineId: 'm-ava', clerkUserId: 'user_ava', handle: 'ava', status: 'running', imageVersion: 'b1',
      provisionedAt: T0.toISOString(), activationState: 'authorized' });
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  const app = () => createRunShareRoutes({
    db, platformSecret: SECRET, edgeSecret: EDGE, gates: { umbrellaOn: true, enabled: async () => true },
    bylineFor: async () => 'Ava', now: () => T0,
  });
  const bearer = `Bearer ${buildPlatformRuntimeVerificationToken({ handle: 'ava', machineId: 'm-ava', runtimeSlot: 'primary' }, SECRET, 1)}`;
  const publish = (a: ReturnType<typeof app>, body: unknown, auth = bearer) => a.request('/internal/growth/runtimes/ava/run-shares', {
    method: 'POST', body: JSON.stringify(body), headers: { authorization: auth, 'content-type': 'application/json' },
  });

  it('publishes with the runtime bearer and serves a static, strict, unindexed, uncached page', async () => {
    const a = app();
    const response = await publish(a, { snapshot: SNAPSHOT, showName: true });
    expect(response.status).toBe(201);
    const { id, url } = await response.json();
    expect(url).toBe(`https://matrix.page/s/${id}`);
    expect(id).toMatch(/^opencode-finished-a-task-[A-Za-z0-9]{10}$/);
    const page = await a.request(`/public/run-shares/${id}`, { headers: { 'x-matrix-sites-edge': EDGE, 'x-matrix-sites-source': '203.0.113.9' } });
    expect(page.status).toBe(200);
    expect(page.headers.get('Content-Security-Policy')).toMatch(/^default-src 'none'; img-src 'self'; style-src 'sha256-/);
    expect(page.headers.get('Content-Security-Policy')).not.toContain('unsafe');
    expect(page.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(page.headers.get('Cache-Control')).toBe('no-store');
    const html = await page.text();
    expect(html).toContain('Ava · with OpenCode on Matrix · Dec 7');
    expect(html).toContain('3 paths, 1 repository, 2 names');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    const dom = new JSDOM(html);
    try {
      const { document } = dom.window;
      const summary = document.querySelector('main article');
      expect(summary?.querySelector('h1')?.textContent).toBe('OpenCode finished a task');
      expect(summary?.querySelector('[aria-label="Run summary"]')?.textContent).toContain('4 min');
      expect(summary?.querySelector('[aria-label="Run summary"]')?.textContent).toContain('48 tests passing');
      expect([...summary!.querySelectorAll('ol li')].map(step => step.textContent)).toEqual(SNAPSHOT.steps);
      const signup = document.querySelector('main aside');
      expect(signup?.querySelector('h2')?.textContent).toBe('Get your own agent computer');
      expect(signup?.querySelector('a')?.textContent).toBe('Start free');
      expect(signup?.querySelector('a')?.href).toBe('https://matrix-os.com/');
      expect(signup?.textContent).not.toContain('extra credit');
    } finally {
      dom.window.close();
    }
  });

  it('bylines "Someone" when the name is off', async () => {
    const a = app();
    const { id } = await (await publish(a, { snapshot: SNAPSHOT, showName: false })).json();
    expect(await (await a.request(`/public/run-shares/${id}`)).text()).toContain('Someone · with OpenCode');
  });

  it('answers 404 at once after a revoke', async () => {
    const a = app();
    const { id } = await (await publish(a, { snapshot: SNAPSHOT, showName: false })).json();
    expect((await a.request(`/internal/growth/runtimes/ava/run-shares/${id}`, { method: 'DELETE', headers: { authorization: bearer } })).status).toBe(204);
    expect((await a.request(`/public/run-shares/${id}`)).status).toBe(404);
  });

  it('lists only active public links owned by the authenticated runtime, without the snapshot body', async () => {
    const a = app();
    const published = await publish(a, { snapshot: SNAPSHOT, showName: true });
    expect(published.status).toBe(201);
    const { id } = await published.json();
    expect((await storeRunShare(db, { clerkUserId: 'user_other', snapshot: SNAPSHOT, showName: false, bylineName: null, at: T0 })).kind).toBe('stored');
    await db.executor.updateTable('growth_run_shares').set({ view_count: 7 }).where('id', '=', id).execute();

    const path = '/internal/growth/runtimes/ava/run-shares';
    const headers = { authorization: bearer };
    const listed = await a.request(path, { headers });
    expect(listed.status).toBe(200);
    expect(listed.headers.get('Cache-Control')).toBe('no-store');
    expect(await listed.json()).toEqual({ links: [{
      kind: 'run_page', id, title: SNAPSHOT.title, access: 'Anyone with the link', expiresAt: null, views: 7,
    }] });
    expect((await a.request(path)).status).toBe(401);

    expect((await a.request(`${path}/${id}`, { method: 'DELETE', headers })).status).toBe(204);
    expect(await (await a.request(path, { headers })).json()).toEqual({ links: [] });
  });

  it('refuses a store without the runtime bearer, and an invalid snapshot', async () => {
    const a = app();
    expect((await publish(a, { snapshot: SNAPSHOT, showName: false }, 'Bearer nope')).status).toBe(401);
    expect((await publish(a, { snapshot: { ...SNAPSHOT, steps: [] }, showName: false })).status).toBe(400);
    expect((await publish(a, { snapshot: { ...SNAPSHOT, steps: ['x'.repeat(281)] }, showName: false })).status).toBe(400);
  });

  it('caps an owner at 50 active shares', async () => {
    for (let index = 0; index < 50; index += 1) {
      expect((await storeRunShare(db, { clerkUserId: 'user_ava', snapshot: SNAPSHOT, showName: false, bylineName: null, at: T0 })).kind).toBe('stored');
    }
    expect((await publish(app(), { snapshot: SNAPSHOT, showName: false })).status).toBe(409);
  });

  it('limits views to 60 a minute per source', async () => {
    const a = app();
    const { id } = await (await publish(a, { snapshot: SNAPSHOT, showName: false })).json();
    const statuses: number[] = [];
    for (let index = 0; index < 61; index += 1) {
      statuses.push((await a.request(`/public/run-shares/${id}`, { headers: { 'x-matrix-sites-edge': EDGE, 'x-matrix-sites-source': '198.51.100.1' } })).status);
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(60);
    expect(statuses[60]).toBe(429);
  });
});
