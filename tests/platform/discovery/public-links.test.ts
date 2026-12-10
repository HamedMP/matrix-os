import { createHmac } from 'node:crypto';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateDiscoveryPublic } from '../../../packages/platform/src/discovery/migration.js';
import { signRelay, type DiscoveryRelay } from '../../../packages/platform/src/discovery/relay.js';
import { createDiscoveryPublicRoutes, PUBLIC_PREFIX, publicLinksEnabled, SESSION_COOKIE } from '../../../packages/platform/src/discovery/routes.js';
import { DiscoveryPublicStore, newSlug } from '../../../packages/platform/src/discovery/store.js';
import { verifyRelaySignature } from '../../../packages/gateway/src/discovery/routes/respondent.js';
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from '../platform-db-test-helper.js';

const ORIGIN = 'http://app.test';
const ids = { programmeId: 'dpg_aaaaaaaaaaaaaaaaaaaaaaaaaa', interviewId: 'div_aaaaaaaaaaaaaaaaaaaaaaaaaa' };

describe('Discover public interview links (platform, A3)', () => {
  let test: TestPlatformDb;
  let store: DiscoveryPublicStore;
  let app: Hono;
  let env: Record<string, string>;
  let clock: Date;
  let codes: string[];
  let forwarded: Array<Record<string, unknown>>;
  let slug: string;

  beforeEach(async () => {
    test = await createTestPlatformDb();
    await migrateDiscoveryPublic(test.db.executor);
    store = new DiscoveryPublicStore(test.db, 'platform-secret');
    env = { MATRIX_FLAGS: 'all' };
    clock = new Date('2026-12-08T09:00:00.000Z');
    codes = [];
    forwarded = [];
    const relay: DiscoveryRelay = {
      async forward(_link, body) {
        forwarded.push(body);
        if (body.action === 'identify') return { ok: true, status: 200, body: { participantId: 'dpt_bbbbbbbbbbbbbbbbbbbbbbbbbb', invited: false } };
        return { ok: true, status: 200, body: { echoed: body.action } };
      },
    };
    app = new Hono().route(PUBLIC_PREFIX, createDiscoveryPublicRoutes({ db: test.db, platformSecret: 'platform-secret', store, relay, env, now: () => clock, mailer: { sendCode: async ({ code }) => { codes.push(code); } } }));
    slug = (await store.createLink({ machineId: 'machine-1', handle: 'acme', ...ids, expiresInDays: 14 }, clock)).slug;
  });
  afterEach(async () => destroyTestPlatformDb(test.db));

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.request(new Request(`${ORIGIN}${PUBLIC_PREFIX}/${slug}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, host: 'app.test', ...headers }, body: JSON.stringify(body),
  }));

  async function signIn(): Promise<string> {
    await post('/verify', { email: 'contractor@example.com' });
    const res = await post('/code', { email: 'contractor@example.com', code: codes.at(-1) });
    expect(res.status).toBe(200);
    return res.headers.get('set-cookie')!;
  }

  it('uses 128-bit random slugs', () => {
    expect(slug).toMatch(/^[a-z2-7]{26}$/);
    expect(new Set(Array.from({ length: 200 }, () => newSlug())).size).toBe(200);
  });

  it('sends a code, then sets an HttpOnly cookie scoped to this link path only', async () => {
    const cookie = await signIn();
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain(`Path=${PUBLIC_PREFIX}/${slug}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(forwarded[0]).toEqual({ action: 'identify', email: 'contractor@example.com' });
    const rpc = await post('/rpc', { action: 'mine' }, { cookie: cookie.split(';')[0]! });
    expect(await rpc.json()).toEqual({ echoed: 'mine' });
    expect(forwarded[1]).toEqual({ action: 'mine', participantId: 'dpt_bbbbbbbbbbbbbbbbbbbbbbbbbb' });
  });

  it('answers verify the same way for any email (no enumeration) and keeps only an HMAC', async () => {
    const a = await post('/verify', { email: 'invited@example.com' });
    const b = await post('/verify', { email: 'nobody@example.com' });
    expect([a.status, await a.json()]).toEqual([200, { ok: true }]);
    expect([b.status, await b.json()]).toEqual([200, { ok: true }]);
    const rows = await test.db.executor.selectFrom('discovery_email_codes' as never).selectAll().execute();
    expect(JSON.stringify(rows)).not.toContain('example.com');
  });

  it('allows 5 code attempts, then refuses even the right code; codes expire after 10 minutes', async () => {
    await post('/verify', { email: 'x@example.com' });
    const right = codes.at(-1)!;
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await post('/code', { email: 'x@example.com', code: wrong })).status).toBe(400);
    expect((await post('/code', { email: 'x@example.com', code: right })).status).toBe(400);
    clock = new Date(clock.getTime() + 61 * 60_000);
    await post('/verify', { email: 'y@example.com' });
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect((await post('/code', { email: 'y@example.com', code: codes.at(-1) })).status).toBe(400);
  });

  it('rate-limits verify to 5 per minute per IP, counted in Postgres', async () => {
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await post('/verify', { email: `p${i}@example.com` }, { 'cf-connecting-ip': '203.0.113.9' })).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    const second = new DiscoveryPublicStore(test.db, 'platform-secret');
    expect(await second.allow('verify-ip:203.0.113.9', 5, 60_000, clock)).toBe(false);
  });

  it('refuses a POST from a foreign origin and an rpc without the session cookie', async () => {
    expect((await post('/verify', { email: 'a@example.com' }, { origin: 'https://evil.test' })).status).toBe(403);
    expect((await post('/rpc', { action: 'mine' })).status).toBe(401);
  });

  it('shows a paused link while discover_public_links is off, and an expired link as gone', async () => {
    env.MATRIX_FLAGS = 'all,-discover_public_links';
    expect(publicLinksEnabled(env)).toBe(false);
    expect((await post('/verify', { email: 'a@example.com' })).status).toBe(503);
    expect(await (await app.request(`${ORIGIN}${PUBLIC_PREFIX}/${slug}`)).json()).toEqual({ state: 'paused', verified: false });
    env.MATRIX_FLAGS = 'all';
    clock = new Date(clock.getTime() + 15 * 24 * 60 * 60_000);
    expect(await (await app.request(`${ORIGIN}${PUBLIC_PREFIX}/${slug}`)).json()).toEqual({ state: 'expired', verified: false });
    expect((await post('/verify', { email: 'a@example.com' })).status).toBe(404);
  });

  it('signs relayed bodies so the host gateway verifies them', () => {
    const raw = JSON.stringify({ action: 'mine' });
    const timestamp = String(clock.getTime());
    const signature = signRelay('runtime-token', timestamp, raw);
    expect(verifyRelaySignature('runtime-token', timestamp, signature, raw, clock.getTime())).toBe(true);
    expect(verifyRelaySignature('other-token', timestamp, signature, raw, clock.getTime())).toBe(false);
    expect(verifyRelaySignature('runtime-token', timestamp, signature, `${raw} `, clock.getTime())).toBe(false);
    // A signature keyed with the raw runtime token (any other token use) is not a relay signature.
    const rawKeyed = createHmac('sha256', 'runtime-token').update(`${timestamp}.${raw}`).digest('hex');
    expect(verifyRelaySignature('runtime-token', timestamp, rawKeyed, raw, clock.getTime())).toBe(false);
  });
});
