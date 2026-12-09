import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { academyCertificatesInstalled, createAcademyCertificateRoutes } from '../../../packages/platform/src/academy/certificate-routes.js';
import { buildPlatformRuntimeVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * Matrix Academy verify pages (spec 2796 Q7). Faults detected: a page that shows more than the owner
 * published or runs script, a page that survives Make private, a store without the runtime bearer, and
 * one owner revoking another owner's page.
 */
const SECRET = 's'.repeat(40);
const T0 = '2026-12-07T09:00:00.000Z';
const SLUG = 'AbCdEfGhIjKlMnOpQrStUv';
const CERT = { holderName: 'Sara <b>Lindqvist</b>', trackTitle: 'Agentic coding', trackVersion: 1, lessonCount: 6, issuedAt: T0 };

describe('academy certificate pages', () => {
  let db: PlatformDB;
  let enabled = true;
  let academyOn = new Set(['user_sara', 'user_omar']);
  beforeEach(async () => {
    enabled = true;
    academyOn = new Set(['user_sara', 'user_omar']);
    ({ db } = await createTestPlatformDb());
    for (const [handle, user] of [['sara', 'user_sara'], ['omar', 'user_omar']] as const) {
      await insertUserMachine(db, { machineId: `m-${handle}`, clerkUserId: user, handle, status: 'running', imageVersion: 'b1', provisionedAt: T0, activationState: 'authorized' });
    }
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  const app = () => createAcademyCertificateRoutes({ db, platformSecret: SECRET, installed: () => enabled, academyOn: async (user) => academyOn.has(user) });
  const bearer = (handle: string) => `Bearer ${buildPlatformRuntimeVerificationToken({ handle, machineId: `m-${handle}`, runtimeSlot: 'primary' }, SECRET, 1)}`;
  const put = (a: ReturnType<typeof app>, body: unknown, handle = 'sara', slug = SLUG) => a.request(`/internal/academy/runtimes/${handle}/certificates/${slug}`, {
    method: 'PUT', body: JSON.stringify(body), headers: { authorization: bearer(handle), 'content-type': 'application/json' },
  });

  it('publishes name, track and date only, on a strict, unindexed, uncached page', async () => {
    const a = app();
    expect((await put(a, CERT)).status).toBe(204);
    const page = await a.request(`/public/academy/certificates/${SLUG}`);
    expect(page.status).toBe(200);
    expect(page.headers.get('Content-Security-Policy')).toMatch(/^default-src 'none'; style-src 'sha256-/);
    expect(page.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(page.headers.get('Cache-Control')).toBe('no-store');
    const html = await page.text();
    expect(html).toContain('Agentic coding');
    expect(html).toContain('Dec 7, 2026 · 6 verified lessons');
    expect(html).toContain('Sara &lt;b&gt;Lindqvist&lt;/b&gt;');
    expect(html).not.toContain('<b>');
  });

  it('refuses extra fields, a bad slug and a missing bearer', async () => {
    const a = app();
    expect((await put(a, { ...CERT, impact: [{ label: 'x', before: 'a', after: 'b' }] })).status).toBe(400);
    expect((await put(a, CERT, 'sara', 'short')).status).toBe(400);
    const anonymous = await a.request(`/internal/academy/runtimes/sara/certificates/${SLUG}`, { method: 'PUT', body: JSON.stringify(CERT), headers: { 'content-type': 'application/json' } });
    expect(anonymous.status).toBe(401);
  });

  it('answers 404 at once after Make private, and only the owner can revoke', async () => {
    const a = app();
    await put(a, CERT);
    const other = await a.request(`/internal/academy/runtimes/omar/certificates/${SLUG}`, { method: 'DELETE', headers: { authorization: bearer('omar') } });
    expect(other.status).toBe(404);
    expect((await a.request(`/public/academy/certificates/${SLUG}`)).status).toBe(200);
    const mine = await a.request(`/internal/academy/runtimes/sara/certificates/${SLUG}`, { method: 'DELETE', headers: { authorization: bearer('sara') } });
    expect(mine.status).toBe(204);
    expect((await a.request(`/public/academy/certificates/${SLUG}`)).status).toBe(404);
  });

  // Fault: certificate publishing or verification live while the capability is not installed.
  it('is off unless MATRIX_ACADEMY_CERTIFICATES is explicitly on', () => {
    expect(academyCertificatesInstalled({})).toBe(false);
    expect(academyCertificatesInstalled({ MATRIX_ACADEMY_CERTIFICATES: '' })).toBe(false);
    expect(academyCertificatesInstalled({ MATRIX_ACADEMY_CERTIFICATES: 'off' })).toBe(false);
    expect(academyCertificatesInstalled({ MATRIX_ACADEMY_CERTIFICATES: 'yes' })).toBe(false);
    expect(academyCertificatesInstalled({ MATRIX_ACADEMY_CERTIFICATES: ' ON ' })).toBe(true);
  });

  it('refuses publish and verification without the capability, and still lets the owner revoke', async () => {
    const a = app();
    await put(a, CERT);
    enabled = false;
    expect((await a.request(`/public/academy/certificates/${SLUG}`)).status).toBe(404);
    expect((await put(a, CERT, 'sara', 'BbCdEfGhIjKlMnOpQrStUv')).status).toBe(503);
    expect((await a.request(`/internal/academy/runtimes/sara/certificates/${SLUG}`, { method: 'DELETE', headers: { authorization: bearer('sara') } })).status).toBe(204);
    enabled = true;
    expect((await a.request(`/public/academy/certificates/${SLUG}`)).status).toBe(404);
  });

  // Fault: an owner with Academy rolled out off can publish, or their page stays public.
  it('refuses publish and verification with the owner\'s Academy flag off, and still lets the owner revoke', async () => {
    const a = app();
    expect((await put(a, CERT)).status).toBe(204);
    academyOn.delete('user_sara');
    expect((await a.request(`/public/academy/certificates/${SLUG}`)).status).toBe(404);
    expect((await put(a, CERT, 'sara', 'BbCdEfGhIjKlMnOpQrStUv')).status).toBe(503);
    expect((await a.request(`/internal/academy/runtimes/sara/certificates/${SLUG}`, { method: 'DELETE', headers: { authorization: bearer('sara') } })).status).toBe(204);
    academyOn.add('user_sara');
    expect((await a.request(`/public/academy/certificates/${SLUG}`)).status).toBe(404);
    // A failing flag lookup reads as off.
    const failing = createAcademyCertificateRoutes({ db, platformSecret: SECRET, installed: () => true, academyOn: async () => { throw new Error('posthog down'); } });
    expect((await put(failing, CERT)).status).toBe(503);
  });
});
