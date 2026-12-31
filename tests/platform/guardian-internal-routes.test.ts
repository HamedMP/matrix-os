import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import {
  ensureGuardianState,
  getGuardianState,
  insertGuardianIncident,
} from '../../packages/platform/src/database/onboarding-guardian.js';
import {
  createGuardianInternalRoutes,
  type GuardianInternalRoutesOptions,
} from '../../packages/platform/src/guardian/internal-routes.js';
import { deliverGuardianMessageToVps } from '../../packages/platform/src/guardian/vps-delivery.js';
import { startGuardianPurgeTimer } from '../../packages/platform/src/guardian/purge-timer.js';
import { buildOwnedMachineVerificationToken, buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';
import { verifyGuardianMessageProof } from '../../packages/gateway/src/guardian/proof.js';

/** The proof must verify with the gateway's own checker over the exact body sent. */
function expectVerifiableProof(init: RequestInit, handle: string) {
  const headers = new Headers(init.headers);
  const rawBody = new TextEncoder().encode(String(init.body));
  const key = buildPlatformVerificationToken(handle, PLATFORM_SECRET);
  expect(verifyGuardianMessageProof({ header: headers.get('x-matrix-guardian-proof') ?? undefined, key, rawBody, nowMs: Date.now() })).toBe(true);
  expect(verifyGuardianMessageProof({ header: headers.get('x-matrix-guardian-proof') ?? undefined, key,
    rawBody: new TextEncoder().encode(`${String(init.body)} `), nowMs: Date.now() })).toBe(false);
}
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { createJourneyLoader } from '../../packages/platform/src/journey-loader.js';
import { createJourneyRoutes } from '../../packages/platform/src/journey-routes.js';
import { createSubstrateRegistry } from '../../packages/platform/src/substrates/registry.js';
import { createVpsSubstrate } from '../../packages/platform/src/substrates/vps-substrate.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import type { RuntimeSubstrate } from '../../packages/platform/src/substrates/types.js';

const vpsOnly = () => createSubstrateRegistry([createVpsSubstrate({ loadMachine: async () => undefined })]);
const metalSubstrate = (routable: boolean): RuntimeSubstrate => ({
  kind: 'metal',
  startsOnDemand: true,
  resolveUpstream: (machine, target) => routable
    ? { url: `https://metal-host-1.example:8443${target.path}`, hostHeader: `${machine.handle}.matrix-os.com`, headers: { 'x-matrix-host-auth': 'host-cred' } }
    : null,
  ensureRunning: async () => ({ state: 'running' }),
});

const NOW = new Date('2026-12-01T10:30:00.000Z');
const SERVICE_TOKEN = 'guardian-service-token-0123456789abcdef';
const PLATFORM_SECRET = 'platform-secret-for-guardian-tests-0123';
const USER = 'user_alice';
const OTHER = 'user_bob';

function incidentBody(overrides: Record<string, unknown> = {}) {
  return {
    handle: 'alice', clerkUserId: USER, ruleId: 'gateway-crash-loop', errorClass: 'crash_loop',
    phase: 'first_run', service: 'matrix-gateway', action: '/api/chat', count: 3,
    fingerprint: '0123456789abcdef', at: '2026-12-01T10:20:00.000Z', ...overrides,
  };
}

describe('platform/guardian internal routes', () => {
  let db: PlatformDB;
  beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  function routes(overrides: Partial<GuardianInternalRoutesOptions> = {}) {
    return createGuardianInternalRoutes({
      db,
      serviceToken: SERVICE_TOKEN,
      platformSecret: PLATFORM_SECRET,
      verifyInternalToken: (handle, token) => token === `token-for-${handle}`,
      resolveHandleOwner: async (handle) => ({ alice: USER, bob: OTHER } as Record<string, string>)[handle] ?? null,
      loadJourneyState: createJourneyLoader({ db, appOrigin: 'https://app.matrix-os.com', maxProvisionAttempts: 3, now: () => NOW }),
      substrates: vpsOnly(),
      now: () => NOW,
      ...overrides,
    });
  }

  const vpsPost = (app: ReturnType<typeof routes>, path: string, body: unknown, handle = 'alice') => app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-matrix-handle': handle, authorization: `Bearer token-for-${handle}` },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const central = (app: ReturnType<typeof routes>, path: string, init: RequestInit = {}, token = SERVICE_TOKEN) =>
    app.request(path, {
      ...init,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
    });

  describe('POST /internal/guardian/incidents', () => {
    beforeEach(async () => { await ensureGuardianState(db, { clerkUserId: USER, now: NOW, handle: 'alice' }); });

    it('stores a summary and returns the window end', async () => {
      const res = await vpsPost(routes(), '/internal/guardian/incidents', incidentBody());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: 'inserted', windowEndsAt: '2026-12-15T10:30:00.000Z' });
      const rows = await db.executor.selectFrom('onboarding_guardian_incidents').selectAll().execute();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.dedup_key).toBe(`${USER}:gateway-crash-loop:crash_loop:2026-12-01T10`);
    });

    it('rejects an unknown key with 422', async () => {
      const res = await vpsPost(routes(), '/internal/guardian/incidents', incidentBody({ logLine: 'raw text' }));
      expect(res.status).toBe(422);
    });

    it('rejects a body over 4 KB with 413', async () => {
      const res = await vpsPost(routes(), '/internal/guardian/incidents', JSON.stringify(incidentBody({ action: 'x'.repeat(5000) })));
      expect(res.status).toBe(413);
    });

    it('ignores a duplicate in the same hour with 200 duplicate', async () => {
      const app = routes();
      await vpsPost(app, '/internal/guardian/incidents', incidentBody());
      const res = await vpsPost(app, '/internal/guardian/incidents', incidentBody({ at: '2026-12-01T10:05:00.000Z', count: 9 }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: 'duplicate' });
    });

    it("rejects another owner's handle with 403", async () => {
      const res = await vpsPost(routes(), '/internal/guardian/incidents', incidentBody({ handle: 'bob' }), 'bob');
      expect(res.status).toBe(403);
    });

    it('rejects a bad handle token with 401', async () => {
      const app = routes();
      const res = await app.request('/internal/guardian/incidents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-matrix-handle': 'alice', authorization: 'Bearer wrong' },
        body: JSON.stringify(incidentBody()),
      });
      expect(res.status).toBe(401);
    });

    it("awaits an asynchronous runtime-bearer check: an owned machine's token passes, a refused one gets 401", async () => {
      const app = routes({ verifyInternalToken: async (handle, token) => token === `owned-${handle}` });
      const send = (token: string) => app.request('/internal/guardian/incidents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-matrix-handle': 'alice', authorization: `Bearer ${token}` },
        body: JSON.stringify(incidentBody()),
      });
      expect((await send('token-for-alice')).status).toBe(401);
      expect((await send('owned-alice')).status).toBe(200);
    });

    it('keeps VPS routes working without the service token', async () => {
      const res = await vpsPost(routes({ serviceToken: undefined }), '/internal/guardian/incidents', incidentBody());
      expect(res.status).toBe(200);
    });
  });

  describe('mute and window', () => {
    beforeEach(async () => { await ensureGuardianState(db, { clerkUserId: USER, now: NOW, handle: 'alice' }); });

    it('mutes the owner and caps the body at 1 KB', async () => {
      const app = routes();
      const res = await vpsPost(app, '/internal/guardian/mute', { handle: 'alice', clerkUserId: USER, muted: true });
      expect(res.status).toBe(200);
      expect((await getGuardianState(db, USER))?.muted).toBe(true);
      const big = await vpsPost(app, '/internal/guardian/mute', JSON.stringify({ handle: 'alice', clerkUserId: USER, muted: true, pad: 'x'.repeat(1100) }));
      expect(big.status).toBe(413);
    });

    it('returns the window end for the handle owner', async () => {
      const res = await routes().request('/internal/guardian/window', {
        headers: { 'x-matrix-handle': 'alice', authorization: 'Bearer token-for-alice' },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ windowEndsAt: '2026-12-15T10:30:00.000Z' });
    });
  });

  describe('central routes', () => {
    it('rejects a wrong service token with 401', async () => {
      const res = await central(routes(), '/internal/guardian/stall-rules', {}, 'x'.repeat(40));
      expect(res.status).toBe(401);
    });

    it('returns 503 when the service token is not configured or too short', async () => {
      expect((await central(routes({ serviceToken: undefined }), '/internal/guardian/stall-rules')).status).toBe(503);
      expect((await central(routes({ serviceToken: 'short' }), '/internal/guardian/stall-rules', {}, 'short')).status).toBe(503);
    });

    it('lists stall rules', async () => {
      const res = await central(routes(), '/internal/guardian/stall-rules');
      expect(res.status).toBe(200);
      const body = await res.json() as { rules: Array<{ phase: string; maxDurationSeconds: number }> };
      expect(body.rules).toContainEqual({ phase: 'provisioning', maxDurationSeconds: 900, severity: 'warning' });
      // Disabled until the fleet runs a gateway that reports first chats (R38).
      expect(body.rules.map(rule => rule.phase)).not.toContain('ready_without_chat');
    });

    it('pages incidents and rejects out-of-range cursors with 422', async () => {
      await ensureGuardianState(db, { clerkUserId: USER, now: NOW });
      await insertGuardianIncident(db, {
        clerkUserId: USER, handle: 'alice', source: 'vps', ruleId: 'r', errorClass: 'e', phase: 'first_run',
        payload: { count: 1 }, dedupKey: 'k1', receivedAt: NOW,
      });
      const app = routes();
      const res = await central(app, '/internal/guardian/incidents');
      expect(res.status).toBe(200);
      const body = await res.json() as { incidents: unknown[]; nextCursor: string };
      expect(body.incidents).toHaveLength(1);
      expect(body.nextCursor).toMatch(/^\d+:\d+$/);
      const next = await central(app, `/internal/guardian/incidents?after=${encodeURIComponent(body.nextCursor)}`);
      expect((await next.json() as { incidents: unknown[] }).incidents).toHaveLength(0);
      expect((await central(app, '/internal/guardian/incidents?after=99999999999999999999:1')).status).toBe(422);
      expect((await central(app, '/internal/guardian/incidents?after=1:9223372036854775808')).status).toBe(422);
      expect((await central(app, '/internal/guardian/incidents?after=abc')).status).toBe(422);
    });

    it("lists the owner's current computer handle when signup stored none", async () => {
      await ensureGuardianState(db, { clerkUserId: USER, now: NOW });
      await ensureGuardianState(db, { clerkUserId: OTHER, now: NOW });
      await insertUserMachine(db, {
        machineId: 'machine-alice', clerkUserId: USER, handle: 'alice', status: 'running', runtimeSlot: 'primary',
        provisionedAt: NOW.toISOString(),
      });
      const res = await central(routes(), '/internal/guardian/users');
      expect(res.status).toBe(200);
      const body = await res.json() as { users: Array<{ clerkUserId: string; handle: string | null }> };
      expect(body.users.map(({ clerkUserId, handle }) => ({ clerkUserId, handle }))).toEqual([
        { clerkUserId: USER, handle: 'alice' },
        { clerkUserId: OTHER, handle: null },
      ]);
    });

    it('lists users with journey, phase start and a day-correct message count', async () => {
      await ensureGuardianState(db, { clerkUserId: USER, now: NOW, handle: 'alice' });
      await db.executor.updateTable('onboarding_guardian_state')
        .set({ messages_today: 2, messages_day: '2026-11-30' }).where('clerk_user_id', '=', USER).execute();
      const res = await central(routes(), '/internal/guardian/users');
      expect(res.status).toBe(200);
      const body = await res.json() as { users: Array<Record<string, unknown>>; nextCursor: string | null };
      expect(body.nextCursor).toBeNull();
      expect(body.users).toEqual([expect.objectContaining({
        clerkUserId: USER, handle: 'alice', muted: false, messagesToday: 0, stalledSince: null,
        journey: expect.objectContaining({ phase: 'plan_required' }),
        phaseEnteredAt: NOW.toISOString(),
        firstChatOkAt: null,
        windowEndsAt: expect.any(String),
      })]);
    });

    it('paginates users and caps a page at 500', async () => {
      const rows = Array.from({ length: 503 }, (_, i) => ({
        clerk_user_id: `user_${String(i).padStart(4, '0')}`, handle: null,
        window_started_at: NOW.toISOString(), window_ends_at: '2026-12-15T10:30:00.000Z', phase_entered_at: NOW.toISOString(),
        stalled_since: null, last_error_at: null, messages_day: '2026-12-01', last_message_at: null, first_chat_ok_at: null,
      }));
      await db.executor.insertInto('onboarding_guardian_state').values(rows).execute();
      const loadJourneyState = vi.fn(async () => ({ phase: 'plan_required' as const, detail: '', nextAction: { kind: 'open_plans' as const } }));
      const app = routes({ loadJourneyState });
      const first = await central(app, '/internal/guardian/users?limit=1000');
      expect(first.status).toBe(200);
      const page = await first.json() as { users: unknown[]; nextCursor: string };
      expect(page.users).toHaveLength(500);
      expect(page.nextCursor).toBe('user_0499');
      const second = await central(app, `/internal/guardian/users?cursor=${page.nextCursor}`);
      const rest = await second.json() as { users: Array<{ clerkUserId: string }>; nextCursor: string | null };
      expect(rest.users.map(u => u.clerkUserId)).toEqual(['user_0500', 'user_0501', 'user_0502']);
      expect(rest.nextCursor).toBeNull();
      expect((await central(app, '/internal/guardian/users?cursor=not-a-user')).status).toBe(422);
    });
  });

  describe('POST /internal/guardian/messages on metal', () => {
    const send = (app: ReturnType<typeof routes>, incidentId: string) =>
      central(app, '/internal/guardian/messages', { method: 'POST', body: JSON.stringify({ clerkUserId: USER, incidentId, text: 'Hello', surface: 'vps' }) });
    const metalMachine = async (status: string) => {
      await createMetalHostsRepository(db.kysely).upsert({
        id: 'host-1', name: 'host-1', apiUrl: 'https://metal-host-1.example:8443', ingressHost: 'metal-host-1.example',
        status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688,
      });
      await insertUserMachine(db, {
        machineId: 'm-metal', clerkUserId: USER, handle: 'alice', status, substrate: 'metal',
        metalHostId: 'host-1', metalVmId: 'vm-1', provisionedAt: '2026-12-01T09:00:00.000Z',
      });
    };

    beforeEach(async () => { await ensureGuardianState(db, { clerkUserId: USER, now: NOW, handle: 'alice' }); });

    it('delivers through the substrate upstream with its credentials', async () => {
      await metalMachine('running');
      const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
      const app = routes({ fetchImpl, substrates: createSubstrateRegistry([metalSubstrate(true)]) });
      expect(await (await send(app, 'inc-1')).json()).toEqual({ status: 'delivered' });
      const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://metal-host-1.example:8443/api/guardian/message');
      const headers = new Headers(init.headers);
      expect(headers.get('x-matrix-host-auth')).toBe('host-cred');
      expect(headers.get('authorization')).toBe(`Bearer ${buildPlatformVerificationToken('alice', PLATFORM_SECRET)}`);
      expect(headers.has('x-platform-verified')).toBe(false);
      expectVerifiableProof(init, 'alice');
      expect(init.redirect).toBe('error');
    });

    it('answers vps_unreachable without reserving when no upstream resolves', async () => {
      await metalMachine('running');
      const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
      for (const substrates of [createSubstrateRegistry([metalSubstrate(false)]), vpsOnly()]) {
        const res = await send(routes({ fetchImpl, substrates }), 'inc-1');
        expect(await res.json()).toEqual({ status: 'vps_unreachable' });
      }
      expect(fetchImpl).not.toHaveBeenCalled();
      expect((await getGuardianState(db, USER))?.messagesToday).toBe(0);
      expect(await db.executor.selectFrom('onboarding_guardian_messages').selectAll().execute()).toHaveLength(0);
    });

    it('answers vps_asleep without reserving for a suspended runtime', async () => {
      await metalMachine('suspended');
      const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
      const res = await send(routes({ fetchImpl, substrates: createSubstrateRegistry([metalSubstrate(true)]) }), 'inc-1');
      expect(await res.json()).toEqual({ status: 'vps_asleep' });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect((await getGuardianState(db, USER))?.messagesToday).toBe(0);
    });
  });

  describe('journey parity with /api/journey', () => {
    it('reports the same free-plan phase and appends no alternating events', async () => {
      await ensureGuardianState(db, { clerkUserId: USER, now: NOW, handle: 'alice' });
      const config = {
        db, appOrigin: 'https://app.matrix-os.com', maxProvisionAttempts: 3, now: () => NOW,
        resolveFreePlanEligibility: async () => true,
      };
      const journeyApp = createJourneyRoutes({ ...config, resolveUserId: async () => USER });
      const guardianApp = routes({ loadJourneyState: createJourneyLoader(config) });
      const phases: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        phases.push(((await (await journeyApp.request('/api/journey')).json()) as { phase: string }).phase);
        const users = (await (await central(guardianApp, '/internal/guardian/users')).json()) as { users: Array<{ journey: { phase: string } }> };
        phases.push(users.users[0]!.journey.phase);
      }
      expect(new Set(phases)).toEqual(new Set(['install_choices_required']));
      const events = await db.executor.selectFrom('onboarding_journey_events').selectAll().where('clerk_user_id', '=', USER).execute();
      expect(events).toHaveLength(1);
    });
  });

  describe('POST /internal/guardian/messages', () => {
    const send = (
      app: ReturnType<typeof routes>, incidentId: string, text = 'Your computer is still starting.', surface: 'pre_vps' | 'vps' = 'pre_vps',
    ) => central(app, '/internal/guardian/messages', { method: 'POST', body: JSON.stringify({ clerkUserId: USER, incidentId, text, surface }) });
    const messageRows = () => db.executor.selectFrom('onboarding_guardian_messages').selectAll().execute();

    beforeEach(async () => { await ensureGuardianState(db, { clerkUserId: USER, now: NOW, handle: 'alice' }); });

    it('stores a pre-VPS message when there is no running machine, and refuses a 4th with daily_limit', async () => {
      const app = routes();
      for (const id of ['inc-1', 'inc-2', 'inc-3']) {
        const res = await send(app, id);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ status: 'stored' });
      }
      expect(await (await send(app, 'inc-4')).json()).toEqual({ status: 'daily_limit' });
      expect(await (await send(app, 'inc-1')).json()).toEqual({ status: 'duplicate' });
    });

    it('returns muted for a muted user', async () => {
      await db.executor.updateTable('onboarding_guardian_state').set({ muted: true }).where('clerk_user_id', '=', USER).execute();
      expect(await (await send(routes(), 'inc-1')).json()).toEqual({ status: 'muted' });
    });

    it('returns inactive for a user without guardian state', async () => {
      const res = await central(routes(), '/internal/guardian/messages', {
        method: 'POST', body: JSON.stringify({ clerkUserId: OTHER, incidentId: 'inc-1', text: 'Hi', surface: 'pre_vps' }),
      });
      expect(await res.json()).toEqual({ status: 'inactive' });
    });

    it('answers surface_mismatch without reserving when central gated on the VPS surface but there is no running VPS', async () => {
      expect(await (await send(routes(), 'inc-1', 'Hi', 'vps')).json()).toEqual({ status: 'surface_mismatch' });
      expect(await messageRows()).toEqual([]);
      expect((await getGuardianState(db, USER))?.messagesToday).toBe(0);
    });

    it('refuses text outside the shared ASCII allowlist with a generic 422 and reserves nothing', async () => {
      for (const text of ['Caf\u00e9 is open', '\u0430pp is ready', 'Hel\u200blo', 'a\tb', 'Done \u{1F600}']) {
        const res = await send(routes(), 'inc-1', text);
        expect(res.status).toBe(422);
        expect(await res.json()).toEqual({ error: 'Invalid request' });
      }
      expect(await messageRows()).toEqual([]);
      expect(await (await send(routes(), 'inc-2', 'It’s “starting” – almost done…')).json()).toEqual({ status: 'stored' });
    });

    it('rejects a request without a surface', async () => {
      const res = await central(routes(), '/internal/guardian/messages', {
        method: 'POST', body: JSON.stringify({ clerkUserId: USER, incidentId: 'inc-1', text: 'Hi' }),
      });
      expect(res.status).toBe(422);
    });

    it('rejects an oversized or malformed body', async () => {
      const app = routes();
      expect((await send(app, 'inc-1', 'x'.repeat(601))).status).toBe(422);
      const huge = await central(app, '/internal/guardian/messages', { method: 'POST', body: JSON.stringify({ pad: 'x'.repeat(17_000) }) });
      expect(huge.status).toBe(413);
    });

    describe('with a running VPS', () => {
      beforeEach(async () => {
        await insertUserMachine(db, {
          machineId: 'm-alice', clerkUserId: USER, handle: 'alice', status: 'running',
          publicIPv4: '203.0.113.10', provisionedAt: '2026-12-01T09:00:00.000Z',
        });
      });

      it('answers surface_mismatch without reserving or calling the VPS when central gated on the pre-VPS surface', async () => {
        // e.g. a lapsed entitlement: plan_required, yet the old VPS still runs.
        const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
        expect(await (await send(routes({ fetchImpl }), 'inc-1', 'Hi', 'pre_vps')).json()).toEqual({ status: 'surface_mismatch' });
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(await messageRows()).toEqual([]);
        expect((await getGuardianState(db, USER))?.messagesToday).toBe(0);
      });

      it('delivers through the gateway with the platform proof', async () => {
        const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
        const res = await send(routes({ fetchImpl }), 'inc-1', 'Your computer is still starting.', 'vps');
        expect(await res.json()).toEqual({ status: 'delivered' });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe('https://203.0.113.10:443/api/guardian/message');
        expect(init.redirect).toBe('error');
        expect(init.signal).toBeInstanceOf(AbortSignal);
        expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${buildPlatformVerificationToken('alice', PLATFORM_SECRET)}`);
        expect(new Headers(init.headers).has('x-platform-verified')).toBe(false);
        expectVerifiableProof(init, 'alice');
        expect(JSON.parse(String(init.body))).toMatchObject({ incidentId: 'inc-1', text: 'Your computer is still starting.' });
        const message = await db.executor.selectFrom('onboarding_guardian_messages').selectAll().executeTakeFirstOrThrow();
        expect(message.surface).toBe('vps');
        expect(message.delivered_at).toBe(NOW.toISOString());
      });

      it('maps a VPS 409 to vps_refused and still counts the reservation', async () => {
        const fetchImpl = vi.fn(async () => new Response(null, { status: 409 }));
        const res = await send(routes({ fetchImpl }), 'inc-1', 'Hi', 'vps');
        expect(await res.json()).toEqual({ status: 'vps_refused' });
        expect((await getGuardianState(db, USER))?.messagesToday).toBe(1);
      });

      it('maps an asleep runtime after reserving to vps_delivery_failed, since the slot is spent', async () => {
        const fetchImpl = vi.fn(async () => new Response('{"error":"runtime_asleep"}', {
          status: 503, headers: { 'x-matrix-ingress-error': 'runtime_asleep', 'content-type': 'application/json' },
        }));
        expect(await (await send(routes({ fetchImpl }), 'inc-1', 'Hi', 'vps')).json()).toEqual({ status: 'vps_delivery_failed' });
        expect((await getGuardianState(db, USER))?.messagesToday).toBe(1);
      });

      it('maps a network failure after reserving to vps_delivery_failed and still counts the reservation', async () => {
        const fetchImpl = vi.fn(async () => { throw new TypeError('fetch failed'); });
        expect(await (await send(routes({ fetchImpl }), 'inc-1', 'Hi', 'vps')).json()).toEqual({ status: 'vps_delivery_failed' });
        expect((await getGuardianState(db, USER))?.messagesToday).toBe(1);
      });
    });
  });
});

describe('deliverGuardianMessageToVps', () => {
  const message = { id: `gmsg_${'a'.repeat(32)}`, incidentId: 'inc-1', text: 'Hello' };
  const ALICE_MACHINE = { handle: 'alice', machineId: 'machine-alice', runtimeSlot: 'primary', substrate: 'vps' };

  it("signs with an owned machine's own runtime token, which its gateway holds as UPGRADE_TOKEN", async () => {
    const owned = { handle: 'alice', machineId: 'machine-owned', runtimeSlot: 'owned-1', substrate: 'owned', runtimeTokenEpoch: 2 };
    const ownedToken = buildOwnedMachineVerificationToken(owned, PLATFORM_SECRET, 2);
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
    expect(await deliverGuardianMessageToVps({
      machine: owned, upstream: { url: 'https://203.0.113.10:443/api/guardian/message', hostHeader: 'alice.matrix-os.com' }, message,
      platformSecret: PLATFORM_SECRET, fetchImpl: fetchImpl as unknown as typeof fetch,
    })).toBe('delivered');
    const init = fetchImpl.mock.calls[0]![1];
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${ownedToken}`);
    expect(verifyGuardianMessageProof({ header: headers.get('x-matrix-guardian-proof') ?? undefined, key: ownedToken,
      rawBody: new TextEncoder().encode(String(init.body)), nowMs: Date.now() })).toBe(true);
  });

  it('maps statuses to delivered, refused and unreachable', async () => {
    const call = (status: number) => deliverGuardianMessageToVps({
      machine: ALICE_MACHINE, upstream: { url: 'https://203.0.113.10:443/api/guardian/message', hostHeader: 'alice.matrix-os.com' }, message, platformSecret: PLATFORM_SECRET,
      fetchImpl: async () => new Response(null, { status }),
    });
    expect(await call(200)).toBe('delivered');
    expect(await call(409)).toBe('refused');
    expect(await call(500)).toBe('unreachable');
  });

  it('does not call out without a platform secret', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    expect(await deliverGuardianMessageToVps({
      machine: ALICE_MACHINE, upstream: { url: 'https://203.0.113.10:443/api/guardian/message', hostHeader: 'alice.matrix-os.com' }, message, platformSecret: '', fetchImpl,
    })).toBe('unreachable');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('startGuardianPurgeTimer', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('purges expired rows each interval and does not hold the process open', async () => {
    const { db } = await createTestPlatformDb();
    try {
      await ensureGuardianState(db, { clerkUserId: USER, now: new Date('2026-10-01T00:00:00.000Z') });
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const timer = startGuardianPurgeTimer(db, () => NOW, 1_000);
      expect(timer.hasRef()).toBe(false);
      vi.advanceTimersByTime(1_000);
      vi.useRealTimers();
      await vi.waitFor(async () => { expect(await getGuardianState(db, USER)).toBeUndefined(); });
      clearInterval(timer);
    } finally {
      await destroyTestPlatformDb(db);
    }
  });
});
