import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { FleetRole } from '../../packages/contracts/src/fleet-admin.js';
import {
  createFleetAdminAuth,
  createFleetViewerResolver,
  type FleetAdminAuthOptions,
  type FleetAppContextDecision,
} from '../../packages/platform/src/fleet-admin/auth.js';
import { createFleetAdminRoutes } from '../../packages/platform/src/fleet-admin/routes.js';
import { fleetFlagReader } from '../../packages/platform/src/fleet-admin/wiring.js';
import { issueSyncJwt } from '../../packages/platform/src/sync-jwt.js';

/**
 * Spec 2731 §3 and §8 (ENG-623): who may use the fleet admin API.
 * Faults detected: a non-staff, guest, ungranted or flag-off user reaching
 * fleet data; a machine or runtime credential acting as staff; a request
 * without a verified app context; the approval-page context used on an
 * ordinary route; dependency failures masquerading as "not staff"; the money
 * feature reported for a role that cannot use it; and cookie mutations
 * without the admin header or from a foreign origin.
 */

const ORG = 'org_internal1';
const STAFF = 'user_staff1';
const OWNER_CONTEXT = `owner;matrix-fleet-admin;${'a'.repeat(64)}`;
const JWT_SECRET = 'j'.repeat(40);

interface Fakes {
  viewer?: { actorId: string; provenance: 'clerk-browser' | 'clerk-device' } | null;
  member?: boolean;
  membershipRole?: string | null;
  grant?: FleetRole | null;
  panel?: boolean;
  money?: boolean;
  appContext?: FleetAppContextDecision;
  internalOrganizationId?: string | null;
}

function authOptions(fakes: Fakes = {}): FleetAdminAuthOptions {
  return {
    resolveViewer: async () => (fakes.viewer === undefined ? { actorId: STAFF, provenance: 'clerk-browser' } : fakes.viewer),
    internalOrganizationId: fakes.internalOrganizationId === undefined ? ORG : fakes.internalOrganizationId,
    membership: {
      isCurrentMember: async (org, actor) => org === ORG && actor === STAFF && (fakes.member ?? true),
      membershipRole: async () => (fakes.membershipRole === undefined ? 'org:member' : fakes.membershipRole),
    },
    grants: { activeRole: async () => (fakes.grant === undefined ? 'viewer' : fakes.grant) },
    flags: { panelEnabled: async () => fakes.panel ?? true, moneyEnabled: async () => fakes.money ?? true },
    appContext: { verify: async () => fakes.appContext ?? 'ok' },
  };
}

function app(options: FleetAdminAuthOptions, allowedOrigins = ['https://app.matrix-os.com']): Hono {
  const host = new Hono();
  host.route('/api/admin/fleet', createFleetAdminRoutes({
    auth: createFleetAdminAuth(options), allowedOrigins, logError: () => {},
  }));
  return host;
}

async function session(options: FleetAdminAuthOptions, headers: Record<string, string> = { 'x-matrix-app-context': OWNER_CONTEXT }) {
  const res = await app(options).request('/api/admin/fleet/session', { headers });
  return { status: res.status, body: await res.json() as Record<string, unknown>, cache: res.headers.get('cache-control') };
}

describe('fleet admin authorization', () => {
  it('returns the viewer role and derived permissions to staff', async () => {
    const res = await session(authOptions({ grant: 'operator' }));
    expect(res.status).toBe(200);
    expect(res.cache).toBe('no-store');
    expect(res.body).toEqual({
      actorId: STAFF, role: 'operator',
      permissions: ['fleet:read', 'fleet:pii', 'fleet:lifecycle'],
      // Money is on for the person, but an operator cannot use it.
      features: { panel: true, money: false },
    });
  });

  it('reports money actions only to billing staff with the money flag', async () => {
    expect((await session(authOptions({ grant: 'billing' }))).body.features).toEqual({ panel: true, money: true });
    expect((await session(authOptions({ grant: 'owner', money: false }))).body.features).toEqual({ panel: true, money: false });
  });

  it('refuses an unauthenticated request', async () => {
    expect(await session(authOptions({ viewer: null }))).toMatchObject({ status: 401, body: { error: 'unauthorized' } });
  });

  it.each([
    ['the panel flag is off', { panel: false }],
    ['the person is not an internal-org member', { member: false }],
    ['the person is an internal-org guest', { membershipRole: 'org:guest' }],
    ['the membership has no role', { membershipRole: null }],
    ['the person holds no fleet grant', { grant: null }],
  ] as const)('answers the same not_staff when %s', async (_label, fakes) => {
    expect(await session(authOptions(fakes))).toMatchObject({ status: 403, body: { error: 'not_staff' } });
  });

  it('reads the membership role only after the membership refresh settles', async () => {
    // The refresh demotes the stored member to a guest; a role read racing it would see org:member.
    let stored = 'org:member';
    const options = authOptions();
    options.membership = {
      isCurrentMember: async () => { await new Promise((resolve) => setTimeout(resolve, 5)); stored = 'org:guest'; return true; },
      membershipRole: async () => stored,
    };
    expect(await session(options)).toMatchObject({ status: 403, body: { error: 'not_staff' } });
  });

  it('fails closed with 503 when the internal org or membership projection is missing', async () => {
    expect(await session(authOptions({ internalOrganizationId: null }))).toMatchObject({ status: 503, body: { error: 'unavailable' } });
    expect(await session({ ...authOptions(), membership: undefined })).toMatchObject({ status: 503, body: { error: 'unavailable' } });
  });

  it('reports a failing dependency as unavailable, never as not_staff', async () => {
    const log = vi.fn();
    const options = authOptions();
    options.grants = { activeRole: async () => { throw new Error('connection terminated: db-host-7'); } };
    const host = new Hono();
    host.route('/api/admin/fleet', createFleetAdminRoutes({ auth: createFleetAdminAuth(options), allowedOrigins: [], logError: log }));
    const res = await host.request('/api/admin/fleet/session', { headers: { 'x-matrix-app-context': OWNER_CONTEXT } });
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).toBe('{"error":"unavailable"}');
    expect(log).toHaveBeenCalledOnce();
  });

  it('requires a verified app context', async () => {
    expect(await session(authOptions(), {})).toMatchObject({ status: 403, body: { error: 'forbidden' } });
    expect(await session(authOptions(), { 'x-matrix-app-context': 'owner;../x;zz' })).toMatchObject({ status: 403, body: { error: 'forbidden' } });
    expect(await session(authOptions({ appContext: 'forbidden' }))).toMatchObject({ status: 403, body: { error: 'forbidden' } });
    expect(await session(authOptions({ appContext: 'expired' }))).toMatchObject({ status: 409, body: { error: 'expired' } });
  });

  it('refuses the approval-page context on ordinary routes', async () => {
    // Only the session, build list and build-approval actions accept it (layer 4).
    const res = await app(authOptions()).request('/api/admin/fleet/hosts', { headers: { 'x-matrix-app-context': 'platform_page' } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
  });

  it('rejects unexpected query parameters', async () => {
    const res = await app(authOptions()).request('/api/admin/fleet/session?debug=1', { headers: { 'x-matrix-app-context': OWNER_CONTEXT } });
    expect(res.status).toBe(400);
  });

  it('answers unknown admin paths with a generic not_found', async () => {
    const res = await app(authOptions()).request('/api/admin/fleet/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});

describe('fleet admin mutation guard', () => {
  const host = app(authOptions());
  it('refuses a mutation without the admin header', async () => {
    const res = await host.request('/api/admin/fleet/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(403);
  });

  it('refuses a cookie mutation from a foreign or missing origin', async () => {
    for (const origin of [undefined, 'https://evil.example']) {
      const res = await host.request('/api/admin/fleet/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-matrix-admin': '1', cookie: '__session=x', ...(origin ? { origin } : {}) },
        body: '{}',
      });
      expect(res.status).toBe(403);
    }
  });

  it('refuses a non-JSON mutation', async () => {
    const res = await host.request('/api/admin/fleet/session', { method: 'POST', headers: { 'x-matrix-admin': '1', 'content-type': 'text/plain' }, body: 'x' });
    expect(res.status).toBe(400);
  });
});

describe('fleet viewer resolver', () => {
  async function resolve(resolver: ReturnType<typeof createFleetViewerResolver>, headers: Record<string, string>) {
    let viewer: unknown;
    const host = new Hono();
    host.get('/', async (c) => { viewer = await resolver(c); return c.text('ok'); });
    await host.request('/', { headers });
    return viewer;
  }

  it('accepts a device session established through Clerk', async () => {
    const { token } = await issueSyncJwt({ secret: JWT_SECRET, clerkUserId: STAFF, handle: 'staff', gatewayUrl: 'https://x', sessionProvenance: 'clerk-device' });
    const resolver = createFleetViewerResolver({ platformJwtSecret: JWT_SECRET });
    expect(await resolve(resolver, { authorization: `Bearer ${token}` })).toEqual({ actorId: STAFF, provenance: 'clerk-device' });
  });

  it('refuses a platform token with no human session provenance (machine and runtime tokens)', async () => {
    const { token } = await issueSyncJwt({ secret: JWT_SECRET, clerkUserId: STAFF, handle: 'staff', gatewayUrl: 'https://x' });
    const clerkAuth = { extractToken: vi.fn(() => token), verify: vi.fn() };
    const resolver = createFleetViewerResolver({ platformJwtSecret: JWT_SECRET, clerkAuth });
    expect(await resolve(resolver, { authorization: `Bearer ${token}` })).toBeNull();
    expect(clerkAuth.verify).not.toHaveBeenCalled();
  });

  it('accepts a Clerk browser session from the cookie', async () => {
    const clerkAuth = {
      extractToken: vi.fn(() => 'clerk-token'),
      verify: vi.fn(async () => ({ authenticated: true, userId: STAFF, sessionId: 'sess_1', tokenExpiresAt: Math.floor(Date.now() / 1000) + 60 })),
    };
    const resolver = createFleetViewerResolver({ clerkAuth });
    expect(await resolve(resolver, { cookie: '__session=clerk-token' }))
      .toEqual({ actorId: STAFF, provenance: 'clerk-browser', sessionId: 'sess_1' });
  });

  it('refuses a valid Clerk token that is not a live browser session (no sid or no expiry)', async () => {
    for (const result of [
      { authenticated: true, userId: STAFF },
      { authenticated: true, userId: STAFF, sessionId: 'sess_1' },
      { authenticated: true, userId: STAFF, sessionId: 'sess_1', tokenExpiresAt: Math.floor(Date.now() / 1000) - 5 },
    ]) {
      const clerkAuth = { extractToken: vi.fn(() => 'clerk-token'), verify: vi.fn(async () => result) };
      expect(await resolve(createFleetViewerResolver({ clerkAuth }), { authorization: 'Bearer clerk-token' })).toBeNull();
    }
  });

  it('accepts a browser-labelled sync JWT only with verified human-browser evidence', async () => {
    const resolver = createFleetViewerResolver({ platformJwtSecret: JWT_SECRET });
    const base = { secret: JWT_SECRET, clerkUserId: STAFF, handle: 'staff', gatewayUrl: 'https://x', sessionProvenance: 'clerk-browser' as const };
    const unverified = (await issueSyncJwt(base)).token;
    expect(await resolve(resolver, { authorization: `Bearer ${unverified}` })).toBeNull();
    const verified = (await issueSyncJwt({ ...base, verifiedHumanBrowser: true })).token;
    expect(await resolve(resolver, { authorization: `Bearer ${verified}` })).toEqual({ actorId: STAFF, provenance: 'clerk-browser' });
  });

  it('returns null for an invalid Clerk session', async () => {
    const clerkAuth = { extractToken: vi.fn(() => 'bad'), verify: vi.fn(async () => ({ authenticated: false })) };
    expect(await resolve(createFleetViewerResolver({ clerkAuth }), { cookie: '__session=bad' })).toBeNull();
  });
});

describe('fleet flag reader', () => {
  it('fails closed when flags are unconfigured or unknown', async () => {
    expect(await fleetFlagReader(undefined).panelEnabled(STAFF)).toBe(false);
    expect(await fleetFlagReader({ evaluate: async () => undefined }).panelEnabled(STAFF)).toBe(false);
    const evaluate = vi.fn(async (flag: string) => flag === 'fleet-admin-panel');
    const reader = fleetFlagReader({ evaluate });
    expect(await reader.panelEnabled(STAFF)).toBe(true);
    expect(await reader.moneyEnabled(STAFF)).toBe(false);
    expect(evaluate).toHaveBeenCalledWith('fleet-admin-panel', { distinctId: STAFF });
  });
});
