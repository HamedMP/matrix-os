import { Hono } from 'hono';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveFleetState, type FleetRole } from '../../packages/contracts/src/fleet-admin.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createFleetClerkAdapter, createFleetPostHogAdapter } from '../../packages/platform/src/fleet-admin/adapters.js';
import { createFleetAdminAuth } from '../../packages/platform/src/fleet-admin/auth.js';
import { createFleetPanels, FLEET_PANEL_CACHE_MAX } from '../../packages/platform/src/fleet-admin/panels.js';
import { createFleetRateLimiter } from '../../packages/platform/src/fleet-admin/rate-limit.js';
import { fleetStateSql, readUsage } from '../../packages/platform/src/fleet-admin/read-model.js';
import { readBoundedJson } from '../../packages/platform/src/fleet-admin/adapters.js';
import { createFleetAdminRoutes } from '../../packages/platform/src/fleet-admin/routes.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * Spec 2731 §4 and §5.1 (ENG-623): the fleet admin read API on the real schema.
 * Faults detected: the SQL fleet state drifting from the shared definition
 * (sleeping vs billing-suspended); deleted or preview machines in counts;
 * pagination skipping or repeating rows; viewers seeing unmasked emails or
 * searching by email; panels served without their permission; a failing
 * Stripe panel affecting others; PII reads not logged; unbounded caches or
 * rate buckets; and external ids interpolated into a PostHog query.
 */

const NOW = new Date('2026-12-01T10:00:00.000Z');
const STAFF = 'user_staff1';
const CONTEXT = { 'x-matrix-app-context': `owner;matrix-fleet-admin;${'a'.repeat(64)}` };
let db: PlatformDB;

beforeEach(async () => { ({ db } = await createTestPlatformDb({ serializeTransactions: true })); });
afterEach(async () => { await destroyTestPlatformDb(db); });

async function machine(id: string, fields: Record<string, unknown> = {}) {
  await db.executor.insertInto('user_machines').values({
    machine_id: id, clerk_user_id: `user_${id.replace(/[^A-Za-z0-9]/g, '')}`, handle: id.toLowerCase(),
    provisioned_at: `2026-11-${String(10 + Number(id.replace(/\D/g, '') || 0)).padStart(2, '0')}T00:00:00.000Z`,
    status: 'running', ...fields,
  } as never).execute();
}

async function freeOwner(clerkUserId: string) {
  await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
    addon_runtime_slots, default_server_type, allowed_server_types, effective_from, updated_at)
    VALUES (${clerkUserId}, 'free', 'free', 'active', 1, 1, 0, '', '[]', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
}

async function hostRow(id: string) {
  await createMetalHostsRepository(db.kysely).upsert({
    id, name: id, apiUrl: `https://${id}.example.com`, ingressHost: `${id}.example.com`, status: 'active',
    memoryCapacityMib: 262_144, admissionCeilingMib: 200_000,
  });
}

function routes(role: FleetRole, extra: Partial<Parameters<typeof createFleetAdminRoutes>[0]> = {}) {
  const auth = createFleetAdminAuth({
    resolveViewer: async () => ({ actorId: STAFF, provenance: 'clerk-browser' }),
    internalOrganizationId: 'org_internal1',
    membership: { isCurrentMember: async () => true, membershipRole: async () => 'org:member' },
    grants: { activeRole: async () => role },
    flags: { panelEnabled: async () => true, moneyEnabled: async () => true },
    appContext: { verify: async () => 'ok' },
  });
  const host = new Hono();
  host.route('/api/admin/fleet', createFleetAdminRoutes({ auth, db, allowedOrigins: [], logError: (_c, e) => { if (process.env.DEBUG_FLEET) console.error(e); }, now: () => NOW, ...extra }));
  return (path: string) => host.request(`/api/admin/fleet${path}`, { headers: CONTEXT });
}

describe('fleet state', () => {
  it('computes the same state in SQL as the shared definition', async () => {
    await hostRow('host-a');
    await freeOwner('user_free1');
    const cases = [
      { id: 'm1', status: 'running', substrate: 'vps', owner: 'user_m1' },
      { id: 'm2', status: 'suspended', substrate: 'metal', owner: 'user_free1' },
      { id: 'm3', status: 'suspended', substrate: 'metal', owner: 'user_paid1' },
      { id: 'm4', status: 'suspended', substrate: 'vps', owner: 'user_free1' },
      { id: 'm5', status: 'resizing', substrate: 'vps', owner: 'user_m5' },
      { id: 'm6', status: 'failed', substrate: 'vps', owner: 'user_m6' },
      { id: 'm7', status: 'weird', substrate: 'vps', owner: 'user_m7' },
    ];
    for (const c of cases) {
      await machine(c.id, {
        clerk_user_id: c.owner, status: c.status, substrate: c.substrate, runtime_slot: c.id,
        ...(c.substrate === 'metal' ? { metal_host_id: 'host-a' } : {}),
      });
    }
    // An active override makes a free owner not sleep, exactly as the sleeper decides.
    const rows = await sql<{ machine_id: string; state: string }>`
      SELECT m.machine_id, ${fleetStateSql(NOW.toISOString())} AS state FROM user_machines m ORDER BY m.machine_id
    `.execute(db.executor);
    for (const row of rows.rows) {
      const c = cases.find((x) => x.id === row.machine_id)!;
      expect(row.state).toBe(deriveFleetState({ status: c.status, substrate: c.substrate, freeOwner: c.owner === 'user_free1' }));
    }
    expect(rows.rows.find((r) => r.machine_id === 'm2')?.state).toBe('sleeping');
    expect(rows.rows.find((r) => r.machine_id === 'm3')?.state).toBe('billing_suspended');
  });
});

describe('fleet read routes', () => {
  beforeEach(async () => {
    await hostRow('host-a');
    await freeOwner('user_m1');
    await machine('m1', { substrate: 'metal', metal_host_id: 'host-a', status: 'suspended' });
    await machine('m2', { server_type: 'cpx22', location: 'nbg1' });
    await machine('m3', { server_type: 'cpx22', location: 'nbg1', deleted_at: NOW.toISOString() });
    await machine('m4', { provisioning_class: 'preview' });
    await sql`INSERT INTO users (clerk_id, handle, display_name, email, container_id)
      VALUES ('user_m2', 'm2', 'M Two', 'mtwo@example.com', 'c-m2')`.execute(db.executor);
  });

  it('counts only live customer machines in the overview', async () => {
    const res = await routes('viewer')('/overview');
    expect(res.status).toBe(200);
    const body = await res.json() as { states: { metal: Record<string, number>; vps: Record<string, number> }; hosts: Array<{ id: string; stale: boolean }>; freeTier: { owners: number } };
    expect(body.states).toEqual({ metal: { sleeping: 1 }, vps: { running: 1 } });
    expect(body.hosts).toEqual([expect.objectContaining({ id: 'host-a', stale: true })]);
    expect(body.freeTier.owners).toBe(1);
  });

  it('masks emails for viewers and shows them to operators', async () => {
    const viewer = await (await routes('viewer')('/vms?state=running')).json() as { vms: Array<{ ownerEmail: string | null }> };
    expect(viewer.vms.map((v) => v.ownerEmail)).toEqual(['m***@example.com']);
    const operator = await (await routes('operator')('/vms?state=running')).json() as { vms: Array<{ ownerEmail: string | null }> };
    expect(operator.vms.map((v) => v.ownerEmail)).toEqual(['mtwo@example.com']);
  });

  it('refuses email search to viewers', async () => {
    expect((await routes('viewer')('/vms?q=mtwo%40example.com')).status).toBe(403);
  });

  it('pages through machines without gaps or repeats', async () => {
    for (let i = 5; i < 12; i += 1) await machine(`m${i}`);
    const request = routes('viewer');
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await request(`/vms?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      const body = await res.json() as { vms: Array<{ machineId: string }>; nextCursor: string | null };
      seen.push(...body.vms.map((v) => v.machineId));
      cursor = body.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(9);
    expect(new Set(seen).size).toBe(9);
  });

  it('rejects malformed filters and cursors', async () => {
    const request = routes('viewer');
    for (const path of ['/vms?limit=1000', '/vms?state=nope', '/vms?cursor=%%%', '/vms?extra=1', '/vms/../x', '/hosts/host-a?range=1y']) {
      expect([400, 404]).toContain((await request(path)).status);
    }
    expect((await request('/vms?cursor=bm90LWpzb24')).status).toBe(400);
  });

  it('serves panels only with their permission and logs PII reads', async () => {
    const stripe = { listCharges: vi.fn(async () => []) };
    const panels = createFleetPanels({ db, stripe, now: () => NOW });
    expect((await routes('operator', { panels })('/vms/m2/panels/stripe')).status).toBe(403);
    expect(stripe.listCharges).not.toHaveBeenCalled();
    const res = await routes('billing', { panels })('/vms/m2/panels/stripe');
    expect(res.status).toBe(200);
    const views = await db.executor.selectFrom('fleet_admin_detail_views').selectAll().execute();
    expect(views).toEqual([expect.objectContaining({ actor_clerk_user_id: STAFF, machine_id: 'm2', panel: 'stripe', target_owner_clerk_user_id: 'user_m2' })]);
  });

  it('isolates a failing panel and answers unavailable without provider detail', async () => {
    const panels = createFleetPanels({
      db, now: () => NOW,
      clerk: { getUser: async () => { throw new Error('Clerk 500 secret sk_live_x'); }, findUserIdsByEmail: async () => [] },
    });
    const request = routes('owner', { panels });
    const failed = await request('/vms/m2/panels/clerk');
    expect(failed.status).toBe(503);
    expect(await failed.text()).toBe('{"error":"unavailable"}');
    expect((await request('/vms/m2/panels/usage')).status).toBe(200);
    // Unconfigured integrations are a server problem, never "not found".
    expect((await request('/vms/m2/panels/posthog')).status).toBe(503);
  });

  it('shows only the viewer own actions unless they may audit all', async () => {
    await db.executor.insertInto('fleet_admin_actions').values(['user_other1', STAFF].map((actor, i) => ({
      action_id: `fa_test000000${i}`, actor_clerk_user_id: actor, actor_role: 'operator', idempotency_key: null,
      type: 'vm.wake', target_kind: 'machine', target_id: 'm1', target_owner_clerk_user_id: 'user_m1',
      app_context: '{}', reason_code: 'other', reason: 'r', params: '{}', params_hash: 'a'.repeat(64), summary: '{}',
      amount_minor: null, currency: null, status: 'succeeded', result_code: null, external_ref: null,
      expires_at: NOW, lease_until: null, created_at: NOW, updated_at: NOW, completed_at: NOW, redacted_at: null,
    }))).execute();
    const own = await (await routes('billing')('/actions')).json() as { actions: Array<{ actorClerkUserId: string }> };
    expect(own.actions.map((a) => a.actorClerkUserId)).toEqual([STAFF]);
    const all = await (await routes('owner')('/actions')).json() as { actions: unknown[] };
    expect(all.actions).toHaveLength(2);
    expect((await routes('billing')('/grants')).status).toBe(403);
  });

  it('rate limits reads per actor', async () => {
    const request = routes('viewer', { readLimiter: createFleetRateLimiter({ capacity: 2, refillPerMs: 0 }) });
    expect((await request('/hosts')).status).toBe(200);
    expect((await request('/hosts')).status).toBe(200);
    expect((await request('/hosts')).status).toBe(429);
  });
});

describe('bounded in-memory state', () => {
  it('caps rate buckets and the panel cache', async () => {
    const limiter = createFleetRateLimiter({ capacity: 5, refillPerMs: 0, maxActors: 10 });
    for (let i = 0; i < 50; i += 1) limiter.allow(`user_${i}`);
    expect(limiter.size).toBe(10);
    let t = NOW.getTime();
    const panels = createFleetPanels({ db, now: () => new Date(t) });
    for (let i = 0; i < FLEET_PANEL_CACHE_MAX + 20; i += 1) {
      await panels.read('usage', { machineId: `m${i}`, ownerClerkUserId: 'user_x', substrate: 'vps', hostId: null, metalVmId: null, hetznerServerId: null }, STAFF);
      t += 1;
    }
    expect(panels.cacheSize).toBe(FLEET_PANEL_CACHE_MAX);
  });
});

describe('external adapters', () => {
  it('projects a Clerk user and refuses redirects', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return new Response(JSON.stringify({
        id: 'user_a1', first_name: 'Ada', last_name: 'L', primary_email_address_id: 'e2',
        email_addresses: [{ id: 'e1', email_address: 'old@x.com' }, { id: 'e2', email_address: 'ada@x.com' }],
        created_at: 0, last_sign_in_at: null, banned: false, locked: true, private_metadata: { secret: 'x' },
      }));
    });
    const clerk = createFleetClerkAdapter({ secretKey: 'sk', fetchImpl: fetchImpl as typeof fetch });
    expect(await clerk.getUser('user_a1')).toEqual({
      name: 'Ada L', email: 'ada@x.com', createdAt: '1970-01-01T00:00:00.000Z', lastSignInAt: null, banned: false, locked: true,
    });
  });

  it('passes the PostHog distinct id as a bound value, never inside the query text', async () => {
    const bodies: Array<{ query: { query: string; values: Record<string, string> } }> = [];
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ results: bodies.length === 1 ? [['2026-12-01T09:00:00Z', 12, 3]] : [['$pageview', '2026-12-01T09:00:00Z']] }));
    });
    const posthog = createFleetPostHogAdapter({ apiHost: 'https://eu.posthog.com', projectId: '127225', queryKey: 'phx', fetchImpl: fetchImpl as typeof fetch });
    const id = "user_x' OR 1=1 --";
    const summary = await posthog.summary(id);
    expect(summary).toMatchObject({ events7d: 12, sessions7d: 3, lastSeenAt: '2026-12-01T09:00:00.000Z' });
    for (const body of bodies) {
      expect(body.query.query).not.toContain(id);
      expect(body.query.values).toEqual({ id });
    }
  });
});

describe('Hetzner CPU metrics', () => {
  it('reads a bounded CPU series with a timeout and drops unparseable points', async () => {
    const { createHetznerClient } = await import('../../packages/platform/src/customer-vps-hetzner.js');
    const { loadCustomerVpsConfig } = await import('../../packages/platform/src/customer-vps-config.js');
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toContain('/servers/42/metrics?type=cpu');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return new Response(JSON.stringify({ metrics: { time_series: { cpu: { values: [[1764583200, '12.5'], [1764583500, 'NaN']] } } } }));
    });
    const client = createHetznerClient({ ...loadCustomerVpsConfig({}), hetznerApiToken: 'tok' }, fetchImpl as typeof fetch);
    const end = new Date('2026-12-01T10:00:00.000Z');
    expect(await client.getServerCpuMetrics!(42, { start: new Date(end.getTime() - 3_600_000), end, stepSeconds: 300 }))
      .toEqual([{ at: '2025-12-01T10:00:00.000Z', cpuPercent: 12.5 }]);
  });
});

describe('usage and bounded reads', () => {
  it('reads monthly counters only for the current UTC month', async () => {
    await machine('m1');
    const balance = (period: string) => sql`INSERT INTO ai_funded_runtime_balances (machine_id, owner_id, runtime_slot, month_period_start,
      month_spent_microusd, month_reserved_microusd, updated_at)
      VALUES ('m1', 'user_m1', 'primary', ${period}, 700, 50, ${NOW.toISOString()})
      ON CONFLICT (machine_id) DO UPDATE SET month_period_start = EXCLUDED.month_period_start`.execute(db.executor);
    await balance('2026-11-01T00:00:00.000Z');
    expect(await readUsage(db, 'm1', 'user_m1', NOW)).toMatchObject({ monthSpentMicrousd: 0, monthReservedMicrousd: 0 });
    await balance('2026-12-01T00:00:00.000Z');
    expect(await readUsage(db, 'm1', 'user_m1', NOW)).toMatchObject({ monthSpentMicrousd: 700, monthReservedMicrousd: 50 });
  });

  it('stops reading a response body as soon as it passes the byte limit', async () => {
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(1024)); },
      cancel() { cancelled = true; },
    });
    await expect(readBoundedJson(new Response(body), 4096)).rejects.toThrow('response_too_large');
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
    expect(await readBoundedJson(new Response('{"ok":true}'))).toEqual({ ok: true });
  });
});

describe('Hetzner metrics body limit', () => {
  it('cancels an oversized metrics body instead of buffering it', async () => {
    const { createHetznerClient } = await import('../../packages/platform/src/customer-vps-hetzner.js');
    const { loadCustomerVpsConfig } = await import('../../packages/platform/src/customer-vps-config.js');
    let pulled = 0;
    let cancelled = false;
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(64 * 1024)); },
      cancel() { cancelled = true; },
    })));
    const client = createHetznerClient({ ...loadCustomerVpsConfig({}), hetznerApiToken: 'tok' }, fetchImpl as typeof fetch);
    const end = new Date('2026-12-01T10:00:00.000Z');
    await expect(client.getServerCpuMetrics!(42, { start: new Date(end.getTime() - 3_600_000), end, stepSeconds: 300 }))
      .rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  }, 10_000);
});

describe('action cursor validation', () => {
  it('answers 400, not 500, for an action cursor whose position is not a timestamp', async () => {
    const request = routes('owner');
    for (const p of ['not-a-date', '2026-13-40T99:99:99.000Z', "2026-12-01'; --"]) {
      const cursor = Buffer.from(JSON.stringify({ p, m: 'fa_test00000000' })).toString('base64url');
      const res = await request(`/actions?cursor=${cursor}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_request' });
    }
    const valid = Buffer.from(JSON.stringify({ p: NOW.toISOString(), m: 'fa_test00000000' })).toString('base64url');
    expect((await request(`/actions?cursor=${valid}`)).status).toBe(200);
  });
});
