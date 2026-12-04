import { Hono } from 'hono';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FleetRole } from '../../packages/contracts/src/fleet-admin.js';
import { factorVerificationAgeMinutes } from '../../packages/platform/src/clerk-auth.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { monthsPerPeriod, type FleetStripeActions } from '../../packages/platform/src/fleet-admin/action-handlers.js';
import { createStripeActions, startFleetActionWorker, stripeDefinite } from '../../packages/platform/src/fleet-admin/wiring.js';
import { createFleetClerkActions } from '../../packages/platform/src/fleet-admin/adapters.js';
import Stripe from 'stripe';
import { reconcileCompRuntimeActions, suspendExpiredComps } from '../../packages/platform/src/fleet-admin/comp-expiry.js';
import { dispatchBillingRuntimeActions } from '../../packages/platform/src/billing-runtime-actions.js';
import { listDispatchableBillingRuntimeActions } from '../../packages/platform/src/billing-runtime-action-store.js';
import { createFleetActionService } from '../../packages/platform/src/fleet-admin/actions.js';
import { expirePreparedActions } from '../../packages/platform/src/fleet-admin/action-store.js';
import { createFleetAdminAuth, type FleetActor } from '../../packages/platform/src/fleet-admin/auth.js';
import { FleetAdminError } from '../../packages/platform/src/fleet-admin/errors.js';
import { createFleetAdminRoutes } from '../../packages/platform/src/fleet-admin/routes.js';
import { bootstrapFleetOwner, getActiveFleetGrant, getLiveFleetAppBuild, redactFleetAdminOwner } from '../../packages/platform/src/fleet-admin/store.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * Spec 2731 §5.2, §7.2 and §10 (ENG-623): audited fleet actions.
 * Faults detected: an action executed twice or by another person; a role,
 * money flag or step-up bypass; a refund of another customer's charge or over
 * a cap; a confirmed action whose stored params changed; a crash after Stripe
 * succeeded producing a second refund; the last owner removed; build
 * approval from inside an app; a comp for a free owner; and any transition
 * without its audit event.
 */

const NOW = new Date('2026-12-01T10:00:00.000Z');
const STAFF = 'user_staff1';
const OWNER = 'user_cust1';
const CUSTOMER = 'cus_owner1';
const CHARGE = 'ch_owner1';
const KEY = '11111111-1111-4111-8111-111111111111';
let db: PlatformDB;
let clock: Date;

beforeEach(async () => {
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
  clock = NOW;
  await sql`INSERT INTO billing_customers (clerk_user_id, stripe_customer_id, created_at, updated_at)
    VALUES (${OWNER}, ${CUSTOMER}, ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
});
afterEach(async () => { await destroyTestPlatformDb(db); });

function actor(role: FleetRole, overrides: Partial<FleetActor> = {}): FleetActor {
  return {
    actorId: STAFF, provenance: 'clerk-browser', factorAgeMinutes: 1, role,
    permissions: [], appContext: { kind: 'owner', appId: 'matrix-fleet-admin', buildId: 'a'.repeat(64) },
    features: { panel: true, money: true }, ...overrides,
  };
}

function fakeStripe(overrides: Partial<FleetStripeActions> = {}): FleetStripeActions & { refunds: unknown[] } {
  const refunds: unknown[] = [];
  return {
    refunds,
    retrieveCharge: async (id) => (id === CHARGE ? {
      id: CHARGE, customerId: CUSTOMER, amountMinor: 3000, amountRefundedMinor: 0, currency: 'usd',
      status: 'succeeded', disputed: false, createdAt: NOW.toISOString(),
    } : { id, customerId: 'cus_someone_else', amountMinor: 3000, amountRefundedMinor: 0, currency: 'usd', status: 'succeeded', disputed: false, createdAt: NOW.toISOString() }),
    createRefund: async (input) => { refunds.push(input); return { id: `re_${refunds.length}`, status: 'succeeded' as const }; },
    createCredit: async () => ({ id: 'cbtxn_1' }),
    findRefund: async () => null,
    findCredit: async () => null,
    ...overrides,
  };
}

function service(extra: Partial<Parameters<typeof createFleetActionService>[0]> = {}) {
  return createFleetActionService({
    db, now: () => clock, isStaffCandidate: async () => true,
    refundMaxMinor: 2500, refundDailyMaxMinor: 4000, log: () => {}, ...extra,
  });
}

const refund = (amountMinor: number) => ({
  action: { type: 'billing.refund' as const, clerkUserId: OWNER, chargeId: CHARGE, amountMinor, stripeReason: 'requested_by_customer' as const },
  reasonCode: 'customer_request' as const, reason: 'Asked for a refund',
});

async function events(actionId: string) {
  return (await db.executor.selectFrom('fleet_admin_action_events').select('status').where('action_id', '=', actionId).orderBy('event_id').execute()).map((e) => e.status);
}

describe('prepare and execute', () => {
  it('runs a database action once, with an audit event for every transition', async () => {
    const svc = service();
    const prepared = await svc.prepare(actor('operator'), { action: { type: 'free.invite_add', clerkUserId: OWNER }, reasonCode: 'support_incident', reason: 'Beta access' });
    expect(prepared.requiresStepUp).toBe(false);
    const result = await svc.execute(actor('operator'), prepared.actionId, { idempotencyKey: KEY });
    expect(result).toEqual({ actionId: prepared.actionId, status: 'succeeded', resultCode: 'invited' });
    expect(await svc.execute(actor('operator'), prepared.actionId, { idempotencyKey: KEY })).toEqual(result);
    expect(await events(prepared.actionId)).toEqual(['prepared', 'executing', 'succeeded']);
    const invite = await db.executor.selectFrom('free_tier_invites').selectAll().executeTakeFirst();
    expect(invite).toMatchObject({ clerk_user_id: OWNER, invited_by: STAFF });
  });

  it('refuses a second execution with a different key and execution by another person', async () => {
    const svc = service();
    const prepared = await svc.prepare(actor('operator'), { action: { type: 'free.invite_add', clerkUserId: OWNER }, reasonCode: 'other', reason: 'x' });
    await expect(svc.execute(actor('operator', { actorId: 'user_other1' }), prepared.actionId, { idempotencyKey: KEY }))
      .rejects.toMatchObject({ code: 'not_found' });
    await svc.execute(actor('operator'), prepared.actionId, { idempotencyKey: KEY });
    await expect(svc.execute(actor('operator'), prepared.actionId, { idempotencyKey: '22222222-2222-4222-8222-222222222222' }))
      .rejects.toMatchObject({ code: 'conflict' });
  });

  it('enforces the minimum role, the money flag and the build-approval context', async () => {
    const svc = service({ stripe: fakeStripe() });
    await expect(svc.prepare(actor('viewer'), { action: { type: 'free.invite_add', clerkUserId: OWNER }, reasonCode: 'other', reason: 'x' }))
      .rejects.toMatchObject({ code: 'forbidden' });
    await expect(svc.prepare(actor('operator'), refund(100))).rejects.toMatchObject({ code: 'forbidden' });
    await expect(svc.prepare(actor('billing', { features: { panel: true, money: false } }), refund(100))).rejects.toMatchObject({ code: 'forbidden' });
    const build = { action: { type: 'app.approve_build' as const, ownerClerkUserId: STAFF, appId: 'matrix-fleet-admin', buildId: 'b'.repeat(64) }, reasonCode: 'other' as const, reason: 'x' };
    await expect(svc.prepare(actor('owner'), build)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(svc.prepare(actor('owner', { appContext: { kind: 'platform_page' } }), { action: { type: 'free.invite_add', clerkUserId: OWNER }, reasonCode: 'other', reason: 'x' }))
      .rejects.toMatchObject({ code: 'forbidden' });
  });

  it('re-checks the role at execute and records the refusal', async () => {
    const svc = service();
    const prepared = await svc.prepare(actor('operator'), { action: { type: 'free.invite_add', clerkUserId: OWNER }, reasonCode: 'other', reason: 'x' });
    await expect(svc.execute(actor('viewer'), prepared.actionId, { idempotencyKey: KEY })).rejects.toMatchObject({ code: 'forbidden' });
    expect(await events(prepared.actionId)).toEqual(['prepared', 'executing', 'refused']);
    expect(await db.executor.selectFrom('free_tier_invites').selectAll().execute()).toHaveLength(0);
  });

  it('requires the typed confirmation and refuses tampered stored params', async () => {
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-1', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status: 'running',
    } as never).execute();
    const destroy = vi.fn(async () => {});
    const svc = service({ lifecycle: { wake: vi.fn(), sleep: vi.fn(), resize: vi.fn(), destroy } });
    const prepared = await svc.prepare(actor('owner'), { action: { type: 'vm.destroy', machineId: 'mach-1' }, reasonCode: 'abuse', reason: 'ToS' });
    expect(prepared.confirmText).toBe('alice');
    await expect(svc.execute(actor('owner'), prepared.actionId, { idempotencyKey: KEY, confirmText: 'bob' })).rejects.toMatchObject({ code: 'invalid_request' });
    await db.executor.updateTable('fleet_admin_actions').set({ params: JSON.stringify({ type: 'vm.destroy', machineId: 'mach-2' }) })
      .where('action_id', '=', prepared.actionId).execute();
    await expect(svc.execute(actor('owner'), prepared.actionId, { idempotencyKey: KEY, confirmText: 'alice' })).rejects.toMatchObject({ code: 'conflict' });
    expect(destroy).not.toHaveBeenCalled();
  });

  it('expires a prepared action after five minutes', async () => {
    const svc = service();
    const prepared = await svc.prepare(actor('operator'), { action: { type: 'free.invite_add', clerkUserId: OWNER }, reasonCode: 'other', reason: 'x' });
    clock = new Date(NOW.getTime() + 5 * 60_000 + 1);
    await expect(svc.execute(actor('operator'), prepared.actionId, { idempotencyKey: KEY })).rejects.toMatchObject({ code: 'expired' });
    expect(await expirePreparedActions(db, clock)).toBe(1);
    expect(await events(prepared.actionId)).toEqual(['prepared', 'expired']);
  });
});

describe('refunds', () => {
  it('refunds only the owner own charge within the per-action cap', async () => {
    const svc = service({ stripe: fakeStripe() });
    await expect(svc.prepare(actor('billing'), { ...refund(100), action: { ...refund(100).action, chargeId: 'ch_other1' } }))
      .rejects.toMatchObject({ code: 'not_found' });
    await expect(svc.prepare(actor('billing'), refund(2600))).rejects.toMatchObject({ code: 'limit' });
  });

  it('needs a fresh reverification and keeps the action prepared until then', async () => {
    const stripe = fakeStripe();
    const svc = service({ stripe });
    const prepared = await svc.prepare(actor('billing'), refund(1000));
    expect(prepared.requiresStepUp).toBe(true);
    for (const stale of [actor('billing', { factorAgeMinutes: 11 }), actor('billing', { factorAgeMinutes: undefined }), actor('billing', { provenance: 'clerk-device' })]) {
      await expect(svc.execute(stale, prepared.actionId, { idempotencyKey: KEY })).rejects.toMatchObject({ code: 'step_up_required' });
    }
    expect(stripe.refunds).toHaveLength(0);
    const done = await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY });
    expect(done).toMatchObject({ status: 'succeeded', resultCode: 'refunded' });
    expect(stripe.refunds).toEqual([expect.objectContaining({
      chargeId: CHARGE, amountMinor: 1000, actionId: prepared.actionId, idempotencyKey: `matrix-fleet-refund:${prepared.actionId}`,
    })]);
    const row = await db.executor.selectFrom('fleet_admin_actions').selectAll().where('action_id', '=', prepared.actionId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'succeeded', external_ref: 're_1', currency: 'usd' });
  });

  it('refuses a refund that would pass the actor daily cap', async () => {
    const stripe = fakeStripe();
    const svc = service({ stripe });
    const first = await svc.prepare(actor('billing'), refund(2500));
    await svc.execute(actor('billing'), first.actionId, { idempotencyKey: KEY });
    const second = await svc.prepare(actor('billing'), refund(2000));
    await expect(svc.execute(actor('billing'), second.actionId, { idempotencyKey: '33333333-3333-4333-8333-333333333333' }))
      .rejects.toMatchObject({ code: 'limit' });
    expect(stripe.refunds).toHaveLength(1);
    expect(await events(second.actionId)).toEqual(['prepared', 'executing', 'refused']);
  });

  it('recovers an interrupted refund by its marker and never refunds twice', async () => {
    let calls = 0;
    const stripe = fakeStripe({
      createRefund: async () => { calls += 1; throw new Error('socket hang up'); },
      findRefund: async (_charge, actionId) => ({ id: `re_found_${actionId.slice(-4)}`, status: 'succeeded' as const }),
    });
    const svc = service({ stripe });
    const prepared = await svc.prepare(actor('billing'), refund(1000));
    expect(await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY })).toMatchObject({ status: 'executing' });
    clock = new Date(NOW.getTime() + 3 * 60_000);
    expect(await svc.reconcileOne()).toBe(true);
    const row = await db.executor.selectFrom('fleet_admin_actions').selectAll().where('action_id', '=', prepared.actionId).executeTakeFirstOrThrow();
    expect(row.status).toBe('succeeded');
    expect(row.external_ref).toMatch(/^re_found_/);
    expect(calls).toBe(1);
    expect(await svc.reconcileOne()).toBe(false);
  });

  it('retries with the same key inside the window and gives up as unknown after it', async () => {
    const keys: string[] = [];
    let fail = true;
    const stripe = fakeStripe({
      createRefund: async (input) => { keys.push(input.idempotencyKey); if (fail) throw new Error('timeout'); return { id: 're_retry', status: 'succeeded' as const }; },
    });
    const svc = service({ stripe });
    const a = await svc.prepare(actor('billing'), refund(500));
    await svc.execute(actor('billing'), a.actionId, { idempotencyKey: KEY });
    fail = false;
    clock = new Date(NOW.getTime() + 3 * 60_000);
    await svc.reconcileOne();
    expect(keys).toEqual([`matrix-fleet-refund:${a.actionId}`, `matrix-fleet-refund:${a.actionId}`]);

    fail = true;
    const b = await svc.prepare(actor('billing'), refund(500));
    await svc.execute(actor('billing'), b.actionId, { idempotencyKey: '44444444-4444-4444-8444-444444444444' });
    clock = new Date(clock.getTime() + 24 * 60 * 60_000);
    const before = keys.length;
    await svc.reconcileOne();
    expect(keys.length).toBe(before);
    const row = await db.executor.selectFrom('fleet_admin_actions').selectAll().where('action_id', '=', b.actionId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'failed', result_code: 'outcome_unknown' });
  });
});

describe('add a month', () => {
  async function entitlement(source: string) {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, effective_from, updated_at)
      VALUES (${OWNER}, ${source}, ${source === 'free' ? 'free' : 'builder'}, 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
  }

  it('grants a 30-day comp to a lapsed paid owner in the same transaction as its audit', async () => {
    await entitlement('stripe');
    const svc = service();
    const prepared = await svc.prepare(actor('billing'), { action: { type: 'billing.add_month', clerkUserId: OWNER, mode: 'comp_override' }, reasonCode: 'billing_error', reason: 'Outage' });
    await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY });
    const override = await db.executor.selectFrom('billing_entitlement_overrides').selectAll().executeTakeFirstOrThrow();
    expect(override).toMatchObject({ clerk_user_id: OWNER, plan_slug: 'builder', created_by: STAFF, expires_at: '2026-12-31T10:00:00.000Z' });
  });

  it('is refused for a free owner and needs a live subscription for a credit', async () => {
    await entitlement('free');
    const svc = service({ stripe: fakeStripe() });
    for (const mode of ['comp_override', 'stripe_credit'] as const) {
      await expect(svc.prepare(actor('billing'), { action: { type: 'billing.add_month', clerkUserId: OWNER, mode }, reasonCode: 'other', reason: 'x' }))
        .rejects.toMatchObject({ code: 'conflict' });
    }
  });
});

describe('staff grants and build approval', () => {
  it('never removes the last owner', async () => {
    await bootstrapFleetOwner(db, { clerkUserId: STAFF, now: NOW });
    const svc = service();
    const prepared = await svc.prepare(actor('owner'), { action: { type: 'staff.revoke', clerkUserId: STAFF }, reasonCode: 'other', reason: 'x' });
    await expect(svc.execute(actor('owner'), prepared.actionId, { idempotencyKey: KEY })).rejects.toMatchObject({ code: 'conflict' });
    expect((await getActiveFleetGrant(db, STAFF))?.role).toBe('owner');
    expect(await events(prepared.actionId)).toEqual(['prepared', 'executing', 'refused']);
  });

  it('grants only internal-org staff candidates', async () => {
    const svc = service({ isStaffCandidate: async (id) => id === 'user_member1' });
    await expect(svc.prepare(actor('owner'), { action: { type: 'staff.grant', clerkUserId: 'user_guest1', role: 'viewer' }, reasonCode: 'other', reason: 'x' }))
      .rejects.toMatchObject({ code: 'conflict' });
    const ok = await svc.prepare(actor('owner'), { action: { type: 'staff.grant', clerkUserId: 'user_member1', role: 'viewer' }, reasonCode: 'other', reason: 'x' });
    await svc.execute(actor('owner'), ok.actionId, { idempotencyKey: KEY });
    expect((await getActiveFleetGrant(db, 'user_member1'))?.role).toBe('viewer');
  });

  it('refuses build approval from any app context while no server-verified approval page exists', async () => {
    await bootstrapFleetOwner(db, { clerkUserId: STAFF, now: NOW });
    const svc = service();
    const approve = { action: { type: 'app.approve_build' as const, ownerClerkUserId: STAFF, appId: 'matrix-fleet-admin', buildId: 'b'.repeat(64) }, reasonCode: 'other' as const, reason: 'release' };
    for (const appContext of [{ kind: 'platform_page' as const }, { kind: 'owner' as const, appId: 'matrix-fleet-admin', buildId: 'a'.repeat(64) }]) {
      await expect(svc.prepare(actor('owner', { appContext }), approve)).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect(await getLiveFleetAppBuild(db, { ownerClerkUserId: STAFF, appId: 'matrix-fleet-admin' })).toBeNull();
  });
});

describe('action routes', () => {
  it('prepares and executes over HTTP with the admin header and body limit', async () => {
    const auth = createFleetAdminAuth({
      resolveViewer: async () => ({ actorId: STAFF, provenance: 'clerk-device' }),
      internalOrganizationId: 'org_internal1',
      membership: { isCurrentMember: async () => true, membershipRole: async () => 'org:member' },
      grants: { activeRole: async () => 'operator' },
      flags: { panelEnabled: async () => true, moneyEnabled: async () => false },
      appContext: { verify: async () => 'ok' },
    });
    const host = new Hono();
    host.route('/api/admin/fleet', createFleetAdminRoutes({ auth, db, actions: service(), allowedOrigins: [], logError: () => {} }));
    const headers = { 'content-type': 'application/json', 'x-matrix-admin': '1', 'x-matrix-app-context': `owner;matrix-fleet-admin;${'a'.repeat(64)}` };
    const prepared = await host.request('/api/admin/fleet/actions/prepare', {
      method: 'POST', headers, body: JSON.stringify({ action: { type: 'free.invite_add', clerkUserId: OWNER }, reasonCode: 'other', reason: 'x' }),
    });
    expect(prepared.status).toBe(201);
    const { actionId } = await prepared.json() as { actionId: string };
    const executed = await host.request(`/api/admin/fleet/actions/${actionId}/execute`, { method: 'POST', headers, body: JSON.stringify({ idempotencyKey: KEY }) });
    expect(await executed.json()).toEqual({ actionId, status: 'succeeded', resultCode: 'invited' });
    const big = await host.request('/api/admin/fleet/actions/prepare', { method: 'POST', headers, body: JSON.stringify({ pad: 'x'.repeat(5000) }) });
    expect(big.status).toBe(400);
    const bad = await host.request('/api/admin/fleet/actions/prepare', { method: 'POST', headers, body: JSON.stringify({ action: { type: 'vm.nuke' }, reasonCode: 'other', reason: 'x' }) });
    expect(await bad.json()).toEqual({ error: 'invalid_request' });
  });
});

describe('Clerk factor verification age', () => {
  it('reads the freshest verified factor from the fva claim', () => {
    expect(factorVerificationAgeMinutes([3, -1])).toBe(3);
    expect(factorVerificationAgeMinutes([20, 5])).toBe(5);
    expect(factorVerificationAgeMinutes([-1, -1])).toBeUndefined();
    expect(factorVerificationAgeMinutes('3')).toBeUndefined();
    expect(factorVerificationAgeMinutes([1, 2, 3])).toBeUndefined();
  });

  it('is a typed FleetAdminError at the boundary', () => {
    expect(new FleetAdminError('limit').code).toBe('limit');
  });
});

describe('review fixes (Greptile, layer 4)', () => {
  async function subscription(interval: string, count: number, amount: number) {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'active', 1, 1, 0, 'cpx22', '["cpx22"]', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await sql`INSERT INTO billing_subscriptions (stripe_subscription_id, stripe_customer_id, clerk_user_id, runtime_slot, plan_slug,
      stripe_price_id, billing_interval, price_unit_amount_minor, price_currency, price_interval_count, price_quantity, status,
      latest_event_created_at, latest_event_id, updated_at)
      VALUES ('sub_1', ${CUSTOMER}, ${OWNER}, 'primary', 'builder', 'price_1', ${interval}, ${amount}, 'usd', ${count}, 1, 'active',
        ${NOW.toISOString()}, 'evt_1', ${NOW.toISOString()})`.execute(db.executor);
  }
  const credit = { action: { type: 'billing.add_month' as const, clerkUserId: OWNER, mode: 'stripe_credit' as const }, reasonCode: 'billing_error' as const, reason: 'Outage' };

  it('credits one month of an annual price, not the whole year', async () => {
    await subscription('year', 1, 24_000);
    const prepared = await service({ stripe: fakeStripe() }).prepare(actor('billing'), credit);
    expect(prepared.summary.title).toContain('20.00 USD');
    expect(monthsPerPeriod('month', 3)).toBe(3);
    expect(monthsPerPeriod('annual', null)).toBe(12);
    expect(monthsPerPeriod('week', 1)).toBeNull();
  });

  it('sends only one of two credits prepared together', async () => {
    await subscription('month', 1, 2_000);
    const credits: unknown[] = [];
    const svc = service({ stripe: fakeStripe({ createCredit: async (input) => { credits.push(input); return { id: `cbtxn_${credits.length}` }; } }) });
    const a = await svc.prepare(actor('billing'), credit);
    const b = await svc.prepare(actor('billing'), credit);
    await svc.execute(actor('billing'), a.actionId, { idempotencyKey: KEY });
    await expect(svc.execute(actor('billing'), b.actionId, { idempotencyKey: '66666666-6666-4666-8666-666666666666' }))
      .rejects.toMatchObject({ code: 'limit' });
    expect(credits).toHaveLength(1);
    expect(await events(b.actionId)).toEqual(['prepared', 'executing', 'refused']);
  });

  it('does not grant a comp to an owner who subscribed after prepare', async () => {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    const svc = service();
    const prepared = await svc.prepare(actor('billing'), { action: { type: 'billing.add_month', clerkUserId: OWNER, mode: 'comp_override' }, reasonCode: 'other', reason: 'x' });
    await sql`INSERT INTO billing_subscriptions (stripe_subscription_id, stripe_customer_id, clerk_user_id, runtime_slot, plan_slug,
      stripe_price_id, status, latest_event_created_at, latest_event_id, updated_at)
      VALUES ('sub_new', ${CUSTOMER}, ${OWNER}, 'primary', 'max', 'price_2', 'active', ${NOW.toISOString()}, 'evt_2', ${NOW.toISOString()})`.execute(db.executor);
    await expect(svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY })).rejects.toMatchObject({ code: 'conflict' });
    expect(await db.executor.selectFrom('billing_entitlement_overrides').selectAll().execute()).toHaveLength(0);
  });

  it('never lets an old ban or unban overwrite a newer decision', async () => {
    const calls: boolean[] = [];
    let fail = true;
    const clerk = { setBanned: async (_id: string, banned: boolean) => { calls.push(banned); if (fail) throw new Error('lost response'); } };
    await db.executor.insertInto('user_machines').values({ machine_id: 'mach-1', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status: 'running' } as never).execute();
    const svc = service({ clerk });
    const unban = await svc.prepare(actor('owner'), { action: { type: 'user.unban', clerkUserId: OWNER }, reasonCode: 'other', reason: 'x' });
    expect(await svc.execute(actor('owner'), unban.actionId, { idempotencyKey: KEY, confirmText: 'alice' })).toMatchObject({ status: 'executing' });
    // While the unban's outcome is unknown, a new ban is refused.
    fail = false;
    const ban = await svc.prepare(actor('owner'), { action: { type: 'user.ban', clerkUserId: OWNER }, reasonCode: 'abuse', reason: 'x' });
    await expect(svc.execute(actor('owner'), ban.actionId, { idempotencyKey: '77777777-7777-4777-8777-777777777777', confirmText: 'alice' }))
      .rejects.toMatchObject({ code: 'conflict' });
    expect(calls).toEqual([false]);
  });

  it('ends a refund Stripe refuses outright instead of leaving it open for a day', async () => {
    const svc = service({ stripe: fakeStripe({ createRefund: async () => stripeDefinite(async () => {
      throw Object.assign(new Error('charge_already_refunded'), { statusCode: 400 });
    }) }) });
    const prepared = await svc.prepare(actor('billing'), refund(1000));
    await expect(svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY })).rejects.toMatchObject({ code: 'conflict' });
    const row = await db.executor.selectFrom('fleet_admin_actions').selectAll().where('action_id', '=', prepared.actionId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'failed', result_code: 'conflict' });
    await expect(stripeDefinite(async () => { throw Object.assign(new Error('rate'), { statusCode: 429 }); })).rejects.toThrow('rate');
  });
});

describe('review fixes (Greptile, layer 4, round 2)', () => {
  it('queues a resume for a billing-suspended paid computer when granting a comp', async () => {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, stripe_subscription_id, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', 'sub_old', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-vps', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status: 'suspended', substrate: 'vps',
    } as never).execute();
    const svc = service();
    const prepared = await svc.prepare(actor('billing'), { action: { type: 'billing.add_month', clerkUserId: OWNER, mode: 'comp_override' }, reasonCode: 'billing_error', reason: 'x' });
    expect(await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY })).toMatchObject({ resultCode: 'comp_granted_resume_queued' });
    const queued = await db.executor.selectFrom('billing_runtime_actions').selectAll().execute();
    expect(queued).toEqual([expect.objectContaining({ machine_id: 'mach-vps', action: 'resume', status: 'queued', stripe_subscription_id: 'sub_old' })]);
  });

  it('counts unresolved refunds of any age and confirmed refunds by completion time', async () => {
    const stripe = fakeStripe({ createRefund: async () => { throw new Error('socket hang up'); } });
    const svc = service({ stripe });
    const stuck = await svc.prepare(actor('billing'), refund(2500));
    expect(await svc.execute(actor('billing'), stuck.actionId, { idempotencyKey: KEY })).toMatchObject({ status: 'executing' });
    // Two days later the refund is still unresolved: it keeps its reservation.
    clock = new Date(NOW.getTime() + 2 * 24 * 60 * 60_000);
    const next = await svc.prepare(actor('billing'), refund(2000));
    await expect(svc.execute(actor('billing'), next.actionId, { idempotencyKey: '99999999-9999-4999-8999-999999999999' }))
      .rejects.toMatchObject({ code: 'limit' });
  });

  it('ends an action on a definite provider refusal even without a wrapped client', async () => {
    const svc = service({ stripe: fakeStripe({ createRefund: async () => { throw Object.assign(new Error('already refunded'), { statusCode: 400 }); } }) });
    const prepared = await svc.prepare(actor('billing'), refund(1000));
    await expect(svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY })).rejects.toMatchObject({ code: 'conflict' });
    const row = await db.executor.selectFrom('fleet_admin_actions').selectAll().where('action_id', '=', prepared.actionId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'failed', result_code: 'provider_refused' });
  });
});

describe('review fixes (Greptile, layer 4, round 3)', () => {
  it('keeps a pending refund open and records success only when Stripe confirms it', async () => {
    let status: 'pending' | 'succeeded' | 'failed' = 'pending';
    const stripe = fakeStripe({
      createRefund: async () => ({ id: 're_pending', status: 'pending' }),
      findRefund: async () => ({ id: 're_pending', status }),
    });
    const svc = service({ stripe });
    const prepared = await svc.prepare(actor('billing'), refund(1000));
    expect(await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY })).toEqual({ actionId: prepared.actionId, status: 'executing', resultCode: 'refund_pending' });
    const row = async () => db.executor.selectFrom('fleet_admin_actions').selectAll().where('action_id', '=', prepared.actionId).executeTakeFirstOrThrow();
    expect(await row()).toMatchObject({ status: 'executing', external_ref: 're_pending' });
    // Still pending at the next check: stays open, still reserved against the cap.
    clock = new Date(NOW.getTime() + 11 * 60_000);
    expect(await svc.reconcileOne()).toBe(true);
    expect((await row()).status).toBe('executing');
    status = 'succeeded';
    clock = new Date(clock.getTime() + 11 * 60_000);
    await svc.reconcileOne();
    expect(await row()).toMatchObject({ status: 'succeeded', result_code: 'refunded' });
  });

  it('records a refund Stripe reports as failed as a failure', async () => {
    const svc = service({ stripe: fakeStripe({ createRefund: async () => ({ id: 're_bad', status: 'failed' }) }) });
    const prepared = await svc.prepare(actor('billing'), refund(1000));
    expect(await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY })).toMatchObject({ status: 'failed', resultCode: 'refund_failed' });
  });

  it('cancels a queued billing suspension when granting a comp', async () => {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, stripe_subscription_id, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', 'sub_old', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-run', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status: 'running', substrate: 'vps',
    } as never).execute();
    await db.executor.insertInto('billing_runtime_actions').values({
      id: 'bra-1', machine_id: 'mach-run', stripe_subscription_id: 'sub_old', action: 'suspend', reason: 'trial_ended_unpaid',
      status: 'queued', execute_after: new Date(NOW.getTime() + 3_600_000).toISOString(), attempts: 0,
      created_at: NOW.toISOString(), updated_at: NOW.toISOString(),
    } as never).execute();
    const svc = service();
    const prepared = await svc.prepare(actor('billing'), { action: { type: 'billing.add_month', clerkUserId: OWNER, mode: 'comp_override' }, reasonCode: 'billing_error', reason: 'x' });
    await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY });
    expect(await db.executor.selectFrom('billing_runtime_actions').select('status').where('id', '=', 'bra-1').executeTakeFirstOrThrow())
      .toEqual({ status: 'canceled' });
  });
});

describe('review fixes (Greptile, layer 4, round 4)', () => {
  it('refuses a forged platform_page header over HTTP', async () => {
    await bootstrapFleetOwner(db, { clerkUserId: STAFF, now: NOW });
    const auth = createFleetAdminAuth({
      resolveViewer: async () => ({ actorId: STAFF, provenance: 'clerk-browser', factorAgeMinutes: 1 }),
      internalOrganizationId: 'org_internal1',
      membership: { isCurrentMember: async () => true, membershipRole: async () => 'org:admin' },
      grants: { activeRole: async () => 'owner' },
      flags: { panelEnabled: async () => true, moneyEnabled: async () => true },
      // The real verifier still trusts the label; the routes must refuse it anyway.
      appContext: { verify: async () => 'ok' },
    });
    const host = new Hono();
    host.route('/api/admin/fleet', createFleetAdminRoutes({ auth, db, actions: service(), allowedOrigins: [], logError: () => {} }));
    const headers = { 'content-type': 'application/json', 'x-matrix-admin': '1', 'x-matrix-app-context': 'platform_page' };
    const forged = await host.request('/api/admin/fleet/actions/prepare', {
      method: 'POST', headers,
      body: JSON.stringify({ action: { type: 'app.approve_build', ownerClerkUserId: STAFF, appId: 'matrix-fleet-admin', buildId: 'b'.repeat(64) }, reasonCode: 'other', reason: 'x' }),
    });
    expect(forged.status).toBe(403);
    expect(await forged.json()).toEqual({ error: 'forbidden' });
    for (const path of ['/api/admin/fleet/session', '/api/admin/fleet/app-builds']) {
      expect((await host.request(path, { headers: { 'x-matrix-app-context': 'platform_page' } })).status).toBe(403);
    }
    expect(await getLiveFleetAppBuild(db, { ownerClerkUserId: STAFF, appId: 'matrix-fleet-admin' })).toBeNull();
    expect(await db.executor.selectFrom('fleet_admin_actions').select('action_id').where('type', '=', 'app.approve_build').execute()).toHaveLength(0);
  });

  it('scenario 3: Stripe rejects createRefund because another refund used up the charge', async () => {
    // The real Stripe SDK error for this case, raised by the real adapter around a stubbed client.
    const exhausted = new Stripe.errors.StripeInvalidRequestError({
      type: 'invalid_request_error', code: 'charge_already_refunded', statusCode: 400,
      message: 'Charge ch_owner1 has already been refunded.',
    } as never);
    const real = createStripeActions({
      charges: { retrieve: async () => ({ id: CHARGE, customer: CUSTOMER, amount: 3000, amount_refunded: 0, currency: 'usd', status: 'succeeded', disputed: false, created: NOW.getTime() / 1000 }) },
      refunds: { create: async () => { throw exhausted; }, list: async () => ({ data: [] }) },
      customers: {},
    } as never);
    const svc = service({ stripe: real });
    const prepared = await svc.prepare(actor('billing'), refund(2500));
    await expect(svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY })).rejects.toMatchObject({ code: 'conflict' });
    const row = await db.executor.selectFrom('fleet_admin_actions').selectAll().where('action_id', '=', prepared.actionId).executeTakeFirstOrThrow();
    expect(row.status).toBe('failed');
    expect(await events(prepared.actionId)).toEqual(['prepared', 'executing', 'failed']);
    // The failed refund holds none of the daily cap: a further full refund is admitted.
    const next = await svc.prepare(actor('billing'), refund(2500));
    await expect(svc.execute(actor('billing'), next.actionId, { idempotencyKey: '12121212-1212-4212-8212-121212121212' }))
      .rejects.toMatchObject({ code: 'conflict' });
    expect((await db.executor.selectFrom('fleet_admin_actions').select('result_code').where('action_id', '=', next.actionId).executeTakeFirstOrThrow()).result_code).not.toBe('limit');
    // Nothing is left for the reconciler.
    clock = new Date(NOW.getTime() + 60 * 60_000);
    expect(await svc.reconcileOne()).toBe(false);
  });

  async function lapsedOwnerWithRunningVps(actionStatus: 'queued' | 'running') {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, stripe_subscription_id, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', 'sub_old', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-run', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status: 'running', substrate: 'vps',
    } as never).execute();
    await db.executor.insertInto('billing_runtime_actions').values({
      id: 'bra-1', machine_id: 'mach-run', stripe_subscription_id: 'sub_old', action: 'suspend', reason: 'trial_ended_unpaid',
      status: actionStatus, execute_after: NOW.toISOString(), attempts: actionStatus === 'running' ? 1 : 0,
      created_at: NOW.toISOString(), updated_at: NOW.toISOString(),
    } as never).execute();
  }
  const comp = { action: { type: 'billing.add_month' as const, clerkUserId: OWNER, mode: 'comp_override' as const }, reasonCode: 'billing_error' as const, reason: 'x' };

  it('scenario 4: a running VPS with a queued suspension, then a comp is granted', async () => {
    await lapsedOwnerWithRunningVps('queued');
    const svc = service();
    const prepared = await svc.prepare(actor('billing'), comp);
    await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY });
    expect(await db.executor.selectFrom('billing_runtime_actions').select(['status']).where('id', '=', 'bra-1').executeTakeFirstOrThrow())
      .toEqual({ status: 'canceled' });
    // The billing dispatcher has nothing left to run against the computer.
    expect(await listDispatchableBillingRuntimeActions(db, new Date(NOW.getTime() + 86_400_000).toISOString(), 10)).toHaveLength(0);
  });

  it('scenario 4b: the suspension is already in flight when the comp is granted', async () => {
    await lapsedOwnerWithRunningVps('running');
    const svc = service();
    const prepared = await svc.prepare(actor('billing'), comp);
    await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY });
    const action = await db.executor.selectFrom('billing_runtime_actions').select(['status', 'cancel_requested_at']).where('id', '=', 'bra-1').executeTakeFirstOrThrow();
    expect(action.cancel_requested_at).not.toBeNull();
    // If the power-off lands anyway, a resume is already queued to run after it settles.
    const resume = await db.executor.selectFrom('billing_runtime_actions').select(['action', 'status', 'execute_after'])
      .where('machine_id', '=', 'mach-run').where('action', '=', 'resume').executeTakeFirstOrThrow();
    expect(resume).toMatchObject({ status: 'queued' });
    expect(Date.parse(resume.execute_after)).toBeGreaterThan(NOW.getTime());
  });

  it('suspends a lapsed owner when the comp expires, but not one whose comp was extended', async () => {
    await lapsedOwnerWithRunningVps('queued');
    await db.executor.deleteFrom('billing_runtime_actions').execute();
    const svc = service();
    const first = await svc.prepare(actor('billing'), comp);
    await svc.execute(actor('billing'), first.actionId, { idempotencyKey: KEY });
    // Before expiry: nothing to do.
    expect(await suspendExpiredComps(db, new Date(NOW.getTime() + 29 * 86_400_000))).toEqual({ handled: 0, suspended: 0 });
    // Extended before expiry: the first comp expires, the extension keeps access.
    clock = new Date(NOW.getTime() + 20 * 86_400_000);
    const second = await svc.prepare(actor('billing'), comp);
    await svc.execute(actor('billing'), second.actionId, { idempotencyKey: '34343434-3434-4434-8434-343434343434' });
    expect(await suspendExpiredComps(db, new Date(NOW.getTime() + 31 * 86_400_000))).toEqual({ handled: 1, suspended: 0 });
    expect(await db.executor.selectFrom('billing_runtime_actions').selectAll().execute()).toHaveLength(0);
    // The extension runs out with no paid access: the running computer is suspended, once.
    const after = new Date(NOW.getTime() + 61 * 86_400_000);
    expect(await suspendExpiredComps(db, after)).toEqual({ handled: 1, suspended: 1 });
    expect(await suspendExpiredComps(db, after)).toEqual({ handled: 0, suspended: 0 });
    expect(await db.executor.selectFrom('billing_runtime_actions').select(['action', 'reason', 'stripe_subscription_id']).execute())
      .toEqual([{ action: 'suspend', reason: 'comp_expired', stripe_subscription_id: 'fleet-comp-expiry:' + (await db.executor.selectFrom('billing_entitlement_overrides').select('id').orderBy('expires_at', 'desc').executeTakeFirstOrThrow()).id }]);
  });

  it('runs the comp expiry on the worker pass', async () => {
    await lapsedOwnerWithRunningVps('queued');
    await db.executor.deleteFrom('billing_runtime_actions').execute();
    await db.executor.insertInto('billing_entitlement_overrides').values({
      id: 'fleet-comp-expired1', clerk_user_id: OWNER, plan_slug: 'builder', status: 'active', max_runtime_slots: 1,
      included_runtime_slots: 1, addon_runtime_slots: 0, default_server_type: 'cpx22', allowed_server_types: '[]',
      reason: 'fleet admin', created_by: STAFF, expires_at: '2026-01-01T00:00:00.000Z', revoked_at: null, created_at: '2025-12-01T00:00:00.000Z',
    } as never).execute();
    const worker = startFleetActionWorker(db, { reconcileOne: async () => false }, () => {}, 20);
    try {
      for (let i = 0; i < 50 && (await db.executor.selectFrom('billing_runtime_actions').select('id').execute()).length === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        await worker.drain();
      }
    } finally { worker.stop(); await worker.drain(); }
    expect(await db.executor.selectFrom('billing_runtime_actions').select(['action', 'reason']).execute())
      .toEqual([{ action: 'suspend', reason: 'comp_expired' }]);
  });

  it('greptile round 4 issue 3: a canceled subscription gets no billing event, the comp still ends with a suspension', async () => {
    await lapsedOwnerWithRunningVps('queued');
    await db.executor.deleteFrom('billing_runtime_actions').execute();
    // The subscription is canceled and will never send another event.
    await sql`INSERT INTO billing_subscriptions (stripe_subscription_id, stripe_customer_id, clerk_user_id, runtime_slot, plan_slug,
      stripe_price_id, status, latest_event_created_at, latest_event_id, updated_at)
      VALUES ('sub_canceled', ${CUSTOMER}, ${OWNER}, 'primary', 'builder', 'price_1', 'canceled', ${NOW.toISOString()}, 'evt_c', ${NOW.toISOString()})`.execute(db.executor);
    const svc = service();
    const prepared = await svc.prepare(actor('billing'), comp);
    await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY });
    // The month ends: the worker's expiry pass queues the suspension on the canceled subscription.
    clock = new Date(NOW.getTime() + 31 * 86_400_000);
    const worker = startFleetActionWorker(db, { reconcileOne: async () => false }, () => {}, 20, () => clock);
    try {
      for (let i = 0; i < 50 && (await db.executor.selectFrom('billing_runtime_actions').select('id').execute()).length === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        await worker.drain();
      }
    } finally { worker.stop(); await worker.drain(); }
    expect(await db.executor.selectFrom('billing_runtime_actions').select(['action', 'reason', 'stripe_subscription_id', 'status']).execute())
      .toEqual([{ action: 'suspend', reason: 'comp_expired', stripe_subscription_id: 'sub_canceled', status: 'queued' }]);
  });

  it('does not suspend an owner who subscribed again after the comp', async () => {
    await lapsedOwnerWithRunningVps('queued');
    await db.executor.deleteFrom('billing_runtime_actions').execute();
    const svc = service();
    const prepared = await svc.prepare(actor('billing'), comp);
    await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY });
    await sql`INSERT INTO billing_subscriptions (stripe_subscription_id, stripe_customer_id, clerk_user_id, runtime_slot, plan_slug,
      stripe_price_id, status, latest_event_created_at, latest_event_id, updated_at)
      VALUES ('sub_new', ${CUSTOMER}, ${OWNER}, 'primary', 'builder', 'price_1', 'active', ${NOW.toISOString()}, 'evt_n', ${NOW.toISOString()})`.execute(db.executor);
    expect(await suspendExpiredComps(db, new Date(NOW.getTime() + 31 * 86_400_000))).toEqual({ handled: 1, suspended: 0 });
  });
});

describe('review fixes (Greptile, layer 4, round 6)', () => {
  async function owner(status: 'running' | 'suspended') {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-1', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status, substrate: 'vps',
    } as never).execute();
  }
  const subscribeAgain = () => sql`INSERT INTO billing_subscriptions (stripe_subscription_id, stripe_customer_id, clerk_user_id, runtime_slot,
    plan_slug, stripe_price_id, status, latest_event_created_at, latest_event_id, updated_at)
    VALUES ('sub_back', ${CUSTOMER}, ${OWNER}, 'primary', 'builder', 'price_1', 'active', ${NOW.toISOString()}, 'evt_b', ${NOW.toISOString()})`.execute(db.executor);
  const queue = (reason: string, action: 'suspend' | 'resume' = 'suspend', status = 'queued') => db.executor.insertInto('billing_runtime_actions').values({
    id: `bra-${reason}-${action}`, machine_id: 'mach-1', stripe_subscription_id: 'sub_old', action, reason, status,
    execute_after: NOW.toISOString(), attempts: 0, created_at: NOW.toISOString(), updated_at: NOW.toISOString(),
    completed_at: status === 'completed' ? NOW.toISOString() : null,
  } as never).execute();
  const vps = () => {
    const calls: string[] = [];
    return { calls, service: {
      suspendForBilling: async (id: string) => { calls.push(`suspend:${id}`); },
      resumeForBilling: async (id: string) => { calls.push(`resume:${id}`); },
    } };
  };

  it('cancels a comp_expired suspension when the owner subscribed again before it ran', async () => {
    await owner('running');
    await queue('comp_expired');
    await subscribeAgain();
    const { calls, service } = vps();
    await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => new Date(NOW.getTime() + 1000) });
    expect(calls).toEqual([]);
    expect((await db.executor.selectFrom('billing_runtime_actions').select('status').executeTakeFirstOrThrow()).status).toBe('canceled');
  });

  it('still runs a comp_expired suspension for an owner without paid access, and leaves other suspensions alone', async () => {
    await owner('running');
    await queue('comp_expired');
    const { calls, service } = vps();
    await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => new Date(NOW.getTime() + 1000) });
    expect(calls).toEqual(['suspend:mach-1']);
  });

  it('resumes a computer suspended by comp expiry once the owner pays again', async () => {
    await owner('suspended');
    await queue('comp_expired', 'suspend', 'completed');
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(0);
    await subscribeAgain();
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(1);
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(0);
    expect(await db.executor.selectFrom('billing_runtime_actions').select(['action', 'status', 'stripe_subscription_id']).where('action', '=', 'resume').execute())
      .toEqual([{ action: 'resume', status: 'queued', stripe_subscription_id: 'sub_back' }]);
  });
});

describe('review fixes (Greptile, layer 4, round 7)', () => {
  it('ends a refund when the reconciler retry gets a definite Stripe refusal', async () => {
    let attempt = 0;
    const stripe = fakeStripe({
      createRefund: async () => {
        attempt += 1;
        // First a lost response; on retry, Stripe says the charge is already fully refunded.
        if (attempt === 1) throw new Error('socket hang up');
        throw Object.assign(new Error('charge_already_refunded'), { statusCode: 400 });
      },
      findRefund: async () => null,
    });
    const svc = service({ stripe });
    const prepared = await svc.prepare(actor('billing'), refund(2500));
    expect(await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY })).toMatchObject({ status: 'executing' });
    clock = new Date(NOW.getTime() + 3 * 60_000);
    await svc.reconcileOne();
    const row = await db.executor.selectFrom('fleet_admin_actions').selectAll().where('action_id', '=', prepared.actionId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'failed', result_code: 'provider_refused' });
    // The cap it held is released at once, not after 23 hours.
    const next = await svc.prepare(actor('billing'), refund(2000));
    await expect(svc.execute(actor('billing'), next.actionId, { idempotencyKey: '56565656-5656-4656-8656-565656565656' }))
      .rejects.not.toMatchObject({ code: 'limit' });
  });

  it('resumes a repaid owner even when more than a page of unpaid owners comes first', async () => {
    // 120 completed comp_expired suspensions of owners who have not paid, then one who has.
    const t = NOW.toISOString();
    for (let i = 0; i < 121; i += 1) {
      const owner = i === 120 ? 'user_repaid1' : `user_unpaid${i}`;
      await db.executor.insertInto('user_machines').values({
        machine_id: `m-${i}`, clerk_user_id: owner, handle: `h${i}`, provisioned_at: t, status: 'suspended', substrate: 'vps',
      } as never).execute();
      await db.executor.insertInto('billing_runtime_actions').values({
        id: `bra-${i}`, machine_id: `m-${i}`, stripe_subscription_id: 'sub_old', action: 'suspend', reason: 'comp_expired',
        status: 'completed', execute_after: t, attempts: 1, created_at: t, updated_at: t,
        completed_at: new Date(NOW.getTime() - (121 - i) * 1000).toISOString(),
      } as never).execute();
    }
    await sql`INSERT INTO billing_subscriptions (stripe_subscription_id, stripe_customer_id, clerk_user_id, runtime_slot, plan_slug,
      stripe_price_id, status, latest_event_created_at, latest_event_id, updated_at)
      VALUES ('sub_repaid', 'cus_r', 'user_repaid1', 'primary', 'builder', 'price_1', 'active', ${t}, 'evt_r', ${t})`.execute(db.executor);
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(1);
    expect(await db.executor.selectFrom('billing_runtime_actions').select('machine_id').where('action', '=', 'resume').execute())
      .toEqual([{ machine_id: 'm-120' }]);
  });
});

describe('review fixes (Greptile, layer 4, round 8)', () => {
  async function resizeFixture(leaseRenewMs?: number) {
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-r', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status: 'running',
      substrate: 'vps', server_type: 'cpx22',
    } as never).execute();
    let finish!: () => void;
    const started = vi.fn();
    const resize = vi.fn(() => { started(); return new Promise<void>((resolve) => { finish = resolve; }); });
    const svc = service({ lifecycle: { wake: vi.fn(), sleep: vi.fn(), resize, destroy: vi.fn() }, ...(leaseRenewMs ? { leaseRenewMs } : {}) });
    const prepared = await svc.prepare(actor('operator'), { action: { type: 'vm.resize', machineId: 'mach-r', serverType: 'cpx32' }, reasonCode: 'support_incident', reason: 'More memory' });
    const running = svc.execute(actor('operator'), prepared.actionId, { idempotencyKey: KEY });
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    return { svc, prepared, running, finish: () => finish() };
  }

  it('keeps a resize leased while it runs past the base lease, so the reconciler leaves it alone', async () => {
    const { svc, prepared, running, finish } = await resizeFixture(10);
    clock = new Date(NOW.getTime() + 3 * 60_000);
    await new Promise((r) => setTimeout(r, 60));
    expect(await svc.reconcileOne()).toBe(false);
    finish();
    expect(await running).toEqual({ actionId: prepared.actionId, status: 'succeeded', resultCode: 'resize_started' });
    expect(await events(prepared.actionId)).toEqual(['prepared', 'executing', 'succeeded']);
  });

  it('answers with the stored outcome when its final write did not land', async () => {
    const { svc, prepared, running, finish } = await resizeFixture();
    // The lease lapsed (for example the process stalled) and the reconciler ended the action.
    await db.executor.updateTable('fleet_admin_actions').set({ lease_until: new Date(NOW.getTime() - 1) })
      .where('action_id', '=', prepared.actionId).execute();
    expect(await svc.reconcileOne()).toBe(true);
    finish();
    expect(await running).toEqual({ actionId: prepared.actionId, status: 'failed', resultCode: 'outcome_unknown' });
    expect(await events(prepared.actionId)).toEqual(['prepared', 'executing', 'failed']);
  });
});

describe('review fixes (Greptile, layer 4, round 9)', () => {
  it('ends an interrupted refund whose owner was deleted, releasing the daily cap', async () => {
    const findRefund = vi.fn(async () => null);
    let failRefund = true;
    const stripe = fakeStripe({
      createRefund: async (input) => { if (failRefund) throw new Error('socket hang up'); return { id: `re_${input.actionId.slice(-4)}`, status: 'succeeded' as const }; },
      findRefund,
    });
    const svc = service({ stripe, refundDailyMaxMinor: 2000 });
    const stuck = await svc.prepare(actor('billing'), refund(1500));
    expect(await svc.execute(actor('billing'), stuck.actionId, { idempotencyKey: KEY })).toMatchObject({ status: 'executing' });
    await db.transaction((trx) => redactFleetAdminOwner(trx, { clerkUserId: OWNER, now: NOW }));

    clock = new Date(NOW.getTime() + 3 * 60_000);
    expect(await svc.reconcileOne()).toBe(true);
    const row = await db.executor.selectFrom('fleet_admin_actions').selectAll().where('action_id', '=', stuck.actionId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'failed', result_code: 'outcome_unknown', lease_until: null });
    expect((await events(stuck.actionId)).at(-1)).toBe('failed');
    expect(findRefund).not.toHaveBeenCalled();
    expect(await svc.reconcileOne()).toBe(false);

    // The released cap admits a new refund for another customer.
    await sql`INSERT INTO billing_customers (clerk_user_id, stripe_customer_id, created_at, updated_at)
      VALUES ('user_cust2', 'cus_owner2', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    failRefund = false;
    const next = await service({
      stripe: fakeStripe({
        retrieveCharge: async (id) => ({ id, customerId: 'cus_owner2', amountMinor: 3000, amountRefundedMinor: 0, currency: 'usd', status: 'succeeded', disputed: false, createdAt: NOW.toISOString() }),
      }),
      refundDailyMaxMinor: 2000,
    }).prepare(actor('billing'), { ...refund(1500), action: { ...refund(1500).action, clerkUserId: 'user_cust2', chargeId: 'ch_owner2' } });
    expect(await svc.execute(actor('billing'), next.actionId, { idempotencyKey: '55555555-5555-4555-8555-555555555555' }))
      .toMatchObject({ status: 'succeeded' });
  });
});

describe('review fixes (Nima, layer 4)', () => {
  it('keeps the audit log redacted when a refund finishes after the account was deleted', async () => {
    let release!: () => void;
    const started = vi.fn();
    const stripe = fakeStripe({
      createRefund: async (input) => {
        started();
        await new Promise<void>((resolve) => { release = resolve; });
        return { id: `re_${input.actionId.slice(-4)}`, status: 'succeeded' as const };
      },
    });
    const svc = service({ stripe });
    const prepared = await svc.prepare(actor('billing'), refund(1000));
    const running = svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY });
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    await db.transaction((trx) => redactFleetAdminOwner(trx, { clerkUserId: OWNER, now: NOW }));
    release();
    expect(await running).toMatchObject({ status: 'succeeded' });
    const events = await db.executor.selectFrom('fleet_admin_action_events').selectAll().where('action_id', '=', prepared.actionId).orderBy('event_id').execute();
    expect(events.at(-1)).toMatchObject({ status: 'succeeded', target_owner_clerk_user_id: null });
    expect(events.at(-1)!.redacted_at).not.toBeNull();
    expect(events.at(-1)!.external_ref).toMatch(/^re_/);
    for (const e of events) {
      expect(e.target_owner_clerk_user_id).toBeNull();
      expect(e.target_id).not.toBe(OWNER);
    }
  });
});

describe('review fixes (Greptile, layer 4, round 10)', () => {
  async function banFor(clerk: { setBanned: (id: string, banned: boolean) => Promise<void> }) {
    await db.executor.insertInto('user_machines').values({ machine_id: 'mach-1', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status: 'running' } as never).execute();
    const svc = service({ clerk });
    const ban = await svc.prepare(actor('owner'), { action: { type: 'user.ban', clerkUserId: OWNER }, reasonCode: 'abuse', reason: 'x' });
    return { svc, ban };
  }
  const statusOf = async (id: string) => db.executor.selectFrom('fleet_admin_actions').select(['status', 'result_code']).where('action_id', '=', id).executeTakeFirstOrThrow();

  it('ends a ban Clerk rejects outright (404) instead of leaving it executing', async () => {
    const clerk = createFleetClerkActions({ secretKey: 'sk_test_x', fetchImpl: (async () => new Response('{}', { status: 404 })) as never });
    const { svc, ban } = await banFor(clerk);
    await expect(svc.execute(actor('owner'), ban.actionId, { idempotencyKey: KEY, confirmText: 'alice' })).rejects.toMatchObject({ code: 'conflict' });
    expect(await statusOf(ban.actionId)).toEqual({ status: 'failed', result_code: 'provider_refused' });
  });

  it('ends an interrupted ban when its retry hits a definite Clerk refusal', async () => {
    let status = 0;
    const clerk = createFleetClerkActions({
      secretKey: 'sk_test_x',
      fetchImpl: (async () => { if (status === 0) throw new Error('socket hang up'); return new Response('{}', { status }); }) as never,
    });
    const { svc, ban } = await banFor(clerk);
    expect(await svc.execute(actor('owner'), ban.actionId, { idempotencyKey: KEY, confirmText: 'alice' })).toMatchObject({ status: 'executing' });
    status = 404;
    clock = new Date(NOW.getTime() + 3 * 60_000);
    expect(await svc.reconcileOne()).toBe(true);
    expect(await statusOf(ban.actionId)).toEqual({ status: 'failed', result_code: 'provider_refused' });
  });

  it('does not repeat an interrupted ban after the retry deadline', async () => {
    const calls: boolean[] = [];
    let fail = true;
    const { svc, ban } = await banFor({ setBanned: async (_id, banned) => { calls.push(banned); if (fail) throw new Error('lost response'); } });
    expect(await svc.execute(actor('owner'), ban.actionId, { idempotencyKey: KEY, confirmText: 'alice' })).toMatchObject({ status: 'executing' });
    fail = false;
    clock = new Date(NOW.getTime() + 24 * 60 * 60_000);
    expect(await svc.reconcileOne()).toBe(true);
    expect(calls).toEqual([true]);
    expect(await statusOf(ban.actionId)).toEqual({ status: 'failed', result_code: 'outcome_unknown' });
  });
});

describe('review fixes (Greptile, layer 4, round 11)', () => {
  it('keeps an interrupted refund open, and its allowance held, when reading it back is rejected', async () => {
    const readRefused = Object.assign(new Error('unauthorized'), { statusCode: 401 });
    const stripe = fakeStripe({
      createRefund: async () => { throw new Error('socket hang up'); },
      findRefund: async () => { throw readRefused; },
    });
    const svc = service({ stripe, refundDailyMaxMinor: 2000 });
    const first = await svc.prepare(actor('billing'), refund(1500));
    expect(await svc.execute(actor('billing'), first.actionId, { idempotencyKey: KEY })).toMatchObject({ status: 'executing' });
    clock = new Date(NOW.getTime() + 3 * 60_000);
    await svc.reconcileOne();
    const row = await db.executor.selectFrom('fleet_admin_actions').select(['status', 'result_code']).where('action_id', '=', first.actionId).executeTakeFirstOrThrow();
    expect(row.status).toBe('executing');
    // The refund may have landed, so it still counts against the daily allowance.
    const second = await svc.prepare(actor('billing'), refund(1000));
    await expect(svc.execute(actor('billing'), second.actionId, { idempotencyKey: '66666666-6666-4666-8666-666666666666' }))
      .rejects.toMatchObject({ code: 'limit' });
  });
});

/**
 * Lock order (Greptile, layer 4, round 12): billing webhooks take the owner
 * billing lock, then entitlement and action rows. A comp grant must do the
 * same, billing lock first, or the two can deadlock. Triggers record, at
 * every write the grant makes, whether this session already holds the
 * owner's billing lock.
 */
describe('a comp grant takes the owner billing lock before billing rows', () => {
  it('holds the billing lock at every entitlement and action write', async () => {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, stripe_subscription_id, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', 'sub_old', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-run', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status: 'running', substrate: 'vps',
    } as never).execute();
    await db.executor.insertInto('billing_runtime_actions').values({
      id: 'bra-1', machine_id: 'mach-run', stripe_subscription_id: 'sub_old', action: 'suspend', reason: 'trial_ended_unpaid',
      status: 'queued', execute_after: NOW.toISOString(), attempts: 0, created_at: NOW.toISOString(), updated_at: NOW.toISOString(),
    } as never).execute();
    await sql.raw(`CREATE TABLE lock_audit (tbl TEXT, held BOOLEAN)`).execute(db.executor);
    await sql.raw(`CREATE OR REPLACE FUNCTION audit_lock_order() RETURNS trigger AS $$
      DECLARE k BIGINT := hashtextextended('billing-owner:${OWNER}', 0); held BOOLEAN;
      BEGIN
        SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
          AND classid = ((k >> 32) & 4294967295)::oid AND objid = (k & 4294967295)::oid) INTO held;
        INSERT INTO lock_audit VALUES (TG_TABLE_NAME, held);
        RETURN NEW;
      END $$ LANGUAGE plpgsql`).execute(db.executor);
    for (const table of ['billing_runtime_actions', 'billing_entitlement_overrides', 'billing_entitlements']) {
      await sql.raw(`CREATE TRIGGER audit_lock_order BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION audit_lock_order()`).execute(db.executor);
    }
    const svc = service();
    const prepared = await svc.prepare(actor('billing'), { action: { type: 'billing.add_month', clerkUserId: OWNER, mode: 'comp_override' }, reasonCode: 'billing_error', reason: 'x' });
    expect(await svc.execute(actor('billing'), prepared.actionId, { idempotencyKey: KEY })).toMatchObject({ status: 'succeeded' });
    const audit = (await sql<{ tbl: string; held: boolean }>`SELECT tbl, held FROM lock_audit`.execute(db.executor)).rows;
    expect(audit.map((r) => r.tbl)).toEqual(expect.arrayContaining(['billing_entitlement_overrides', 'billing_runtime_actions']));
    expect(audit.filter((r) => !r.held)).toEqual([]);
  });
});

describe('review fixes (Greptile, layer 5, round 1)', () => {
  const LATER = new Date(NOW.getTime() + 1000);
  async function owner(status: string) {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-1', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status, substrate: 'vps',
    } as never).execute();
  }
  const setMachine = (status: string) => db.executor.updateTable('user_machines').set({ status } as never).where('machine_id', '=', 'mach-1').execute();
  const subscription = (status: 'active' | 'canceled') => sql`INSERT INTO billing_subscriptions (stripe_subscription_id, stripe_customer_id, clerk_user_id, runtime_slot,
    plan_slug, stripe_price_id, status, latest_event_created_at, latest_event_id, updated_at)
    VALUES ('sub_back', ${CUSTOMER}, ${OWNER}, 'primary', 'builder', 'price_1', ${status}, ${NOW.toISOString()}, 'evt_b', ${NOW.toISOString()})
    ON CONFLICT (stripe_subscription_id) DO UPDATE SET status = EXCLUDED.status`.execute(db.executor);
  const queue = (reason: string, action: 'suspend' | 'resume', status = 'queued') => db.executor.insertInto('billing_runtime_actions').values({
    id: `bra-${reason}-${action}`, machine_id: 'mach-1', stripe_subscription_id: 'sub_old', action, reason, status,
    execute_after: NOW.toISOString(), attempts: 0, created_at: NOW.toISOString(), updated_at: NOW.toISOString(),
    completed_at: status === 'completed' ? NOW.toISOString() : null,
  } as never).execute();
  const actionsOf = () => db.executor.selectFrom('billing_runtime_actions').select(['action', 'reason', 'status']).orderBy('created_at').orderBy('action').execute();

  it('issue 1: undoes a comp-expiry shutdown that was cancelled after it started', async () => {
    await owner('running');
    await queue('comp_expired', 'suspend');
    const calls: string[] = [];
    const service = {
      async suspendForBilling(id: string, shouldContinue: () => Promise<boolean>) {
        calls.push(`suspend:${id}`);
        await setMachine('suspending');
        await subscription('active');
        if (!(await shouldContinue())) return;
      },
      async resumeForBilling(id: string) { calls.push(`resume:${id}`); await setMachine('running'); },
    };
    await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => LATER });
    expect(calls).toEqual(['suspend:mach-1', 'resume:mach-1']);
    expect(await actionsOf()).toEqual([
      { action: 'suspend', reason: 'comp_expired', status: 'canceled' },
      { action: 'resume', reason: 'comp_repaid', status: 'completed' },
    ]);
  });

  it('issue 1: the repaid scan also recovers a cancelled comp-expiry suspension left mid-shutdown', async () => {
    await owner('suspending');
    await queue('comp_expired', 'suspend', 'canceled');
    await subscription('active');
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(1);
  });

  it('issue 2: keeps an expired comp pending while the computer is resizing, then enforces it', async () => {
    await owner('resizing');
    await db.executor.insertInto('billing_entitlement_overrides').values({
      id: 'fleet-comp-00000000-0000-4000-8000-000000000001', clerk_user_id: OWNER, plan_slug: 'builder', status: 'active',
      max_runtime_slots: 1, included_runtime_slots: 1, addon_runtime_slots: 0, default_server_type: 'cpx22', allowed_server_types: '["cpx22"]',
      reason: 'fleet comp', created_by: STAFF, expires_at: new Date(NOW.getTime() + 30 * 86_400_000).toISOString(),
      created_at: NOW.toISOString(),
    } as never).execute();
    const after = new Date(NOW.getTime() + 31 * 86_400_000);
    expect(await suspendExpiredComps(db, after)).toEqual({ handled: 0, suspended: 0 });
    const comp = await db.executor.selectFrom('billing_entitlement_overrides').select('revoked_at').executeTakeFirstOrThrow();
    expect(comp.revoked_at).toBeNull();
    await setMachine('running');
    expect(await suspendExpiredComps(db, after)).toEqual({ handled: 1, suspended: 1 });
  });

  it('issue 3: cancels a repaid resume when paid access ended before it ran', async () => {
    await owner('suspended');
    await queue('comp_expired', 'suspend', 'completed');
    await subscription('active');
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(1);
    await subscription('canceled');
    const calls: string[] = [];
    const service = { suspendForBilling: async (id: string) => { calls.push(`suspend:${id}`); }, resumeForBilling: async (id: string) => { calls.push(`resume:${id}`); } };
    await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => LATER });
    expect(calls).toEqual([]);
    expect((await actionsOf()).find((a) => a.action === 'resume')).toEqual({ action: 'resume', reason: 'comp_repaid', status: 'canceled' });
  });

  it('issue 3: re-suspends a computer whose repaid resume was cancelled after it started', async () => {
    await owner('suspended');
    await queue('comp_expired', 'suspend', 'completed');
    await subscription('active');
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(1);
    const calls: string[] = [];
    const service = {
      async suspendForBilling(id: string) { calls.push(`suspend:${id}`); await setMachine('suspended'); },
      async resumeForBilling(id: string, shouldContinue: () => Promise<boolean>) {
        calls.push(`resume:${id}`);
        await setMachine('resuming');
        await subscription('canceled');
        if (!(await shouldContinue())) return;
      },
    };
    await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => LATER });
    expect(calls).toEqual(['resume:mach-1', 'suspend:mach-1']);
    const latest = await actionsOf();
    expect(latest.filter((a) => a.action === 'resume')).toEqual([{ action: 'resume', reason: 'comp_repaid', status: 'canceled' }]);
    expect(latest.filter((a) => a.action === 'suspend')).toEqual([
      { action: 'suspend', reason: 'comp_expired', status: 'completed' },
      { action: 'suspend', reason: 'comp_expired', status: 'completed' },
    ]);
  });
});

describe('review fixes (Greptile, layer 5, round 2)', () => {
  const LATER = new Date(NOW.getTime() + 1000);
  const RETRY = new Date(NOW.getTime() + 60 * 60_000);
  async function owner(status: string) {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-1', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status, substrate: 'vps',
    } as never).execute();
  }
  const setMachine = (status: string) => db.executor.updateTable('user_machines').set({ status } as never).where('machine_id', '=', 'mach-1').execute();
  const subscription = (status: 'active' | 'canceled') => sql`INSERT INTO billing_subscriptions (stripe_subscription_id, stripe_customer_id, clerk_user_id, runtime_slot,
    plan_slug, stripe_price_id, status, latest_event_created_at, latest_event_id, updated_at)
    VALUES ('sub_back', ${CUSTOMER}, ${OWNER}, 'primary', 'builder', 'price_1', ${status}, ${NOW.toISOString()}, 'evt_b', ${NOW.toISOString()})
    ON CONFLICT (stripe_subscription_id) DO UPDATE SET status = EXCLUDED.status`.execute(db.executor);
  const queue = (reason: string, action: 'suspend' | 'resume', status = 'queued') => db.executor.insertInto('billing_runtime_actions').values({
    id: `bra-${reason}-${action}`, machine_id: 'mach-1', stripe_subscription_id: 'sub_old', action, reason, status,
    execute_after: NOW.toISOString(), attempts: 0, created_at: NOW.toISOString(), updated_at: NOW.toISOString(),
    completed_at: status === 'completed' ? NOW.toISOString() : null,
  } as never).execute();
  const row = (id: string) => db.executor.selectFrom('billing_runtime_actions').select(['status', 'cancel_requested_at']).where('id', '=', id).executeTakeFirstOrThrow();
  const count = (action: string, reason: string) => db.executor.selectFrom('billing_runtime_actions').select('id')
    .where('action', '=', action).where('reason', '=', reason).execute().then((r) => r.length);
  // Injects a failure on the replacement write, between the cancellation and its compensation.
  const failInsertsOf = async (reason: string) => {
    await sql.raw(`CREATE OR REPLACE FUNCTION fail_comp_insert() RETURNS trigger AS $$
      BEGIN IF NEW.reason = '${reason}' THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`).execute(db.executor);
    await sql.raw('CREATE TRIGGER fail_comp_insert BEFORE INSERT ON billing_runtime_actions FOR EACH ROW EXECUTE FUNCTION fail_comp_insert()').execute(db.executor);
  };
  const stopFailing = () => sql.raw('DROP TRIGGER fail_comp_insert ON billing_runtime_actions').execute(db.executor);

  it('cancels a started repaid resume and queues its suspension together, or neither', async () => {
    await owner('suspended');
    await queue('comp_expired', 'suspend', 'completed');
    await subscription('active');
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(1);
    const resumeId = (await db.executor.selectFrom('billing_runtime_actions').select('id').where('reason', '=', 'comp_repaid').executeTakeFirstOrThrow()).id;
    const calls: string[] = [];
    const service = {
      async suspendForBilling(id: string) { calls.push(`suspend:${id}`); await setMachine('suspended'); },
      async resumeForBilling(id: string, shouldContinue: () => Promise<boolean>) {
        calls.push(`resume:${id}`);
        await setMachine('resuming');
        await subscription('canceled');
        if (!(await shouldContinue())) return;
      },
    };
    await failInsertsOf('comp_expired');
    await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => LATER });
    // Neither write landed: the resume is not cancelled and no suspension is queued.
    expect((await row(resumeId)).status).not.toBe('canceled');
    expect((await row(resumeId)).cancel_requested_at).toBeNull();
    expect(await count('suspend', 'comp_expired')).toBe(1);

    await stopFailing();
    calls.length = 0;
    await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => RETRY });
    expect((await row(resumeId)).status).toBe('canceled');
    expect(await count('suspend', 'comp_expired')).toBe(2);
    expect(calls).toEqual(['suspend:mach-1']);
  });

  it('cancels a started comp suspension and queues its resume together, or neither', async () => {
    await owner('running');
    await queue('comp_expired', 'suspend');
    const calls: string[] = [];
    const service = {
      async suspendForBilling(id: string, shouldContinue: () => Promise<boolean>) {
        calls.push(`suspend:${id}`);
        await setMachine('suspending');
        await subscription('active');
        if (!(await shouldContinue())) return;
      },
      async resumeForBilling(id: string) { calls.push(`resume:${id}`); await setMachine('running'); },
    };
    await failInsertsOf('comp_repaid');
    await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => LATER });
    expect((await row('bra-comp_expired-suspend')).status).not.toBe('canceled');
    expect((await row('bra-comp_expired-suspend')).cancel_requested_at).toBeNull();
    expect(await count('resume', 'comp_repaid')).toBe(0);

    await stopFailing();
    calls.length = 0;
    await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => RETRY });
    expect((await row('bra-comp_expired-suspend')).status).toBe('canceled');
    expect(calls).toEqual(['resume:mach-1']);
  });
});

/**
 * Crash points of the comp suspend/resume state machine (spec 2731, layer 5).
 * Each row stops the worker at one point (a service call that never returns
 * is a worker that died mid-step), optionally changes paid access, then runs
 * the normal passes as time moves on. The machine must end in the state the
 * owner pays for: running with paid access, suspended without.
 */
describe('comp runtime actions survive every crash point', () => {
  const MIN = 60_000;
  async function owner(status: string) {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-1', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status, substrate: 'vps',
    } as never).execute();
  }
  const machine = async () => (await db.executor.selectFrom('user_machines').select('status').where('machine_id', '=', 'mach-1').executeTakeFirstOrThrow()).status;
  const setMachine = (status: string) => db.executor.updateTable('user_machines').set({ status } as never).where('machine_id', '=', 'mach-1').execute();
  const pay = (paid: boolean) => sql`INSERT INTO billing_subscriptions (stripe_subscription_id, stripe_customer_id, clerk_user_id, runtime_slot,
    plan_slug, stripe_price_id, status, latest_event_created_at, latest_event_id, updated_at)
    VALUES ('sub_back', ${CUSTOMER}, ${OWNER}, 'primary', 'builder', 'price_1', ${paid ? 'active' : 'canceled'}, ${NOW.toISOString()}, 'evt_b', ${NOW.toISOString()})
    ON CONFLICT (stripe_subscription_id) DO UPDATE SET status = EXCLUDED.status`.execute(db.executor);
  const queue = (reason: 'comp_expired' | 'comp_repaid', action: 'suspend' | 'resume', attempts = 0) => db.executor.insertInto('billing_runtime_actions').values({
    id: `bra-${action}`, machine_id: 'mach-1', stripe_subscription_id: 'sub_old', action, reason, status: 'queued',
    execute_after: NOW.toISOString(), attempts, created_at: new Date(NOW.getTime() - MIN).toISOString(), updated_at: NOW.toISOString(),
  } as never).execute();

  type Crash = 'before_work' | 'mid_work' | 'none';
  /** A fake VPS: each call moves the machine through its real states; `crash` stops the worker at that point once. */
  function vps(plan: { crash: Crash; at: 'suspend' | 'resume'; paidAfterCrash?: boolean; cancelMidWork?: boolean }) {
    let crashed = false;
    const hang = () => new Promise<never>(() => {});
    const step = async (kind: 'suspend' | 'resume', shouldContinue: () => Promise<boolean>) => {
      const [during, done] = kind === 'suspend' ? ['suspending', 'suspended'] : ['resuming', 'running'];
      if (plan.at === kind && !crashed && plan.crash === 'before_work') { crashed = true; return hang(); }
      await setMachine(during);
      if (plan.at === kind && !crashed && plan.cancelMidWork) { crashed = true; await pay(!!plan.paidAfterCrash); }
      if (plan.at === kind && !crashed && plan.crash === 'mid_work') { crashed = true; return hang(); }
      if (!(await shouldContinue())) return;
      await setMachine(done);
    };
    return {
      suspendForBilling: (_id: string, sc: () => Promise<boolean>) => step('suspend', sc),
      resumeForBilling: (_id: string, sc: () => Promise<boolean>) => step('resume', sc),
      afterCrash: async () => { if (crashed && plan.paidAfterCrash !== undefined) await pay(plan.paidAfterCrash); },
    };
  }

  async function runPasses(service: ReturnType<typeof vps>, start: Date) {
    // Dispatcher passes do not await a hung service, so each runs detached.
    void dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => start });
    await new Promise((r) => setTimeout(r, 200));
    await service.afterCrash();
    for (let i = 1; i <= 6; i += 1) {
      const at = new Date(start.getTime() + i * 6 * MIN);
      await reconcileCompRuntimeActions(db, at);
      await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => at });
    }
  }

  const rows: Array<{ name: string; start: string; paid: boolean; queue: ['comp_expired' | 'comp_repaid', 'suspend' | 'resume']; attempts?: number;
    plan: Parameters<typeof vps>[0]; expect: string }> = [
    { name: 'suspend: dies before work, retried', start: 'running', paid: false, queue: ['comp_expired', 'suspend'], plan: { crash: 'before_work', at: 'suspend' }, expect: 'suspended' },
    { name: 'suspend: dies mid-shutdown, retried', start: 'running', paid: false, queue: ['comp_expired', 'suspend'], plan: { crash: 'mid_work', at: 'suspend' }, expect: 'suspended' },
    { name: 'suspend: dies mid-shutdown on the last attempt, continued', start: 'running', paid: false, queue: ['comp_expired', 'suspend'], attempts: 4, plan: { crash: 'mid_work', at: 'suspend' }, expect: 'suspended' },
    { name: 'suspend: dies mid-shutdown, owner pays meanwhile, resumed', start: 'running', paid: false, queue: ['comp_expired', 'suspend'], plan: { crash: 'mid_work', at: 'suspend', paidAfterCrash: true }, expect: 'running' },
    { name: 'suspend: dies mid-shutdown on the last attempt, owner pays, resumed', start: 'running', paid: false, queue: ['comp_expired', 'suspend'], attempts: 4, plan: { crash: 'mid_work', at: 'suspend', paidAfterCrash: true }, expect: 'running' },
    { name: 'suspend: owner pays mid-shutdown, cancelled and undone', start: 'running', paid: false, queue: ['comp_expired', 'suspend'], plan: { crash: 'none', at: 'suspend', cancelMidWork: true, paidAfterCrash: true }, expect: 'running' },
    { name: 'resume: dies mid-start, retried', start: 'suspended', paid: true, queue: ['comp_repaid', 'resume'], plan: { crash: 'mid_work', at: 'resume' }, expect: 'running' },
    { name: 'resume: dies mid-start on the last attempt, continued', start: 'suspended', paid: true, queue: ['comp_repaid', 'resume'], attempts: 4, plan: { crash: 'mid_work', at: 'resume' }, expect: 'running' },
    { name: 'resume: dies mid-start, access ends meanwhile, suspended', start: 'suspended', paid: true, queue: ['comp_repaid', 'resume'], plan: { crash: 'mid_work', at: 'resume', paidAfterCrash: false }, expect: 'suspended' },
    { name: 'resume: dies mid-start on the last attempt, access ends, suspended', start: 'suspended', paid: true, queue: ['comp_repaid', 'resume'], attempts: 4, plan: { crash: 'mid_work', at: 'resume', paidAfterCrash: false }, expect: 'suspended' },
    { name: 'resume: access ends mid-start on the last attempt, cancelled and undone', start: 'suspended', paid: true, queue: ['comp_repaid', 'resume'], attempts: 4, plan: { crash: 'none', at: 'resume', cancelMidWork: true, paidAfterCrash: false }, expect: 'suspended' },
  ];

  for (const row of rows) {
    it(row.name, async () => {
      await owner(row.start);
      await pay(row.paid);
      await queue(row.queue[0], row.queue[1], row.attempts ?? 0);
      await runPasses(vps(row.plan), NOW);
      expect(await machine()).toBe(row.expect);
      // Nothing is left half-done: no action is still running.
      expect(await db.executor.selectFrom('billing_runtime_actions').select('id').where('status', '=', 'running').execute()).toHaveLength(0);
    });
  }

  it('finish fails on the last attempt while cancelling a started resume: the unpaid computer is still suspended later', async () => {
    await owner('suspended');
    await pay(true);
    await queue('comp_repaid', 'resume', 4);
    await sql.raw(`CREATE OR REPLACE FUNCTION fail_comp_insert() RETURNS trigger AS $$
      BEGIN IF NEW.reason = 'comp_expired' THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`).execute(db.executor);
    await sql.raw('CREATE TRIGGER fail_comp_insert BEFORE INSERT ON billing_runtime_actions FOR EACH ROW EXECUTE FUNCTION fail_comp_insert()').execute(db.executor);
    const service = vps({ crash: 'none', at: 'resume', cancelMidWork: true, paidAfterCrash: false });
    await dispatchBillingRuntimeActions({ db, customerVpsService: service as never, now: () => new Date(NOW.getTime() + 1000) });
    expect(await machine()).toBe('resuming');
    await sql.raw('DROP TRIGGER fail_comp_insert ON billing_runtime_actions').execute(db.executor);
    await runPasses(service, new Date(NOW.getTime() + 2000));
    expect(await machine()).toBe('suspended');
  });

  it('a reconcile pass that fails mid-way writes nothing and the next pass completes it', async () => {
    await owner('suspended');
    await pay(true);
    await db.executor.insertInto('billing_runtime_actions').values({
      id: 'bra-done', machine_id: 'mach-1', stripe_subscription_id: 'sub_old', action: 'suspend', reason: 'comp_expired', status: 'completed',
      execute_after: NOW.toISOString(), attempts: 1, created_at: NOW.toISOString(), updated_at: NOW.toISOString(), completed_at: NOW.toISOString(),
    } as never).execute();
    await sql.raw(`CREATE OR REPLACE FUNCTION fail_comp_insert() RETURNS trigger AS $$
      BEGIN IF NEW.reason = 'comp_repaid' THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`).execute(db.executor);
    await sql.raw('CREATE TRIGGER fail_comp_insert BEFORE INSERT ON billing_runtime_actions FOR EACH ROW EXECUTE FUNCTION fail_comp_insert()').execute(db.executor);
    await expect(reconcileCompRuntimeActions(db, NOW)).resolves.toBe(0);
    await sql.raw('DROP TRIGGER fail_comp_insert ON billing_runtime_actions').execute(db.executor);
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(1);
  });
});

describe('review fixes (Nima, layer 5)', () => {
  async function owner(status: string) {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-1', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status, substrate: 'vps',
    } as never).execute();
  }

  it('a resize that starts while expiry is deciding never makes it skip the suspension', async () => {
    await owner('running');
    await db.executor.insertInto('billing_entitlement_overrides').values({
      id: 'fleet-comp-00000000-0000-4000-8000-000000000002', clerk_user_id: OWNER, plan_slug: 'builder', status: 'active',
      max_runtime_slots: 1, included_runtime_slots: 1, addon_runtime_slots: 0, default_server_type: 'cpx22', allowed_server_types: '["cpx22"]',
      reason: 'fleet comp', created_by: STAFF, expires_at: NOW.toISOString(), created_at: NOW.toISOString(),
    } as never).execute();
    const result = await suspendExpiredComps(db, new Date(NOW.getTime() + 1000), {
      // The resize claim lands between expiry's reads (on PostgreSQL it waits on expiry's row lock instead).
      afterAccessCheck: async (_owner, trx) => {
        await trx.executor.updateTable('user_machines').set({ status: 'resizing' } as never).where('machine_id', '=', 'mach-1').execute();
      },
    });
    const suspends = await db.executor.selectFrom('billing_runtime_actions').select(['action', 'reason']).execute();
    const comp = await db.executor.selectFrom('billing_entitlement_overrides').select('revoked_at').executeTakeFirstOrThrow();
    // Either the suspension is queued, or the comp stays pending for a later pass: never revoked with nothing queued.
    expect(result.suspended === 1 ? suspends : comp.revoked_at).toEqual(result.suspended === 1 ? [{ action: 'suspend', reason: 'comp_expired' }] : null);
    expect(result).toEqual({ handled: 1, suspended: 1 });
  });

  it('resumes a customer who pays again long after the comp suspension', async () => {
    await owner('suspended');
    const longAgo = new Date(NOW.getTime() - 91 * 86_400_000).toISOString();
    await db.executor.insertInto('billing_runtime_actions').values({
      id: 'bra-old', machine_id: 'mach-1', stripe_subscription_id: 'sub_old', action: 'suspend', reason: 'comp_expired', status: 'completed',
      execute_after: longAgo, attempts: 1, created_at: longAgo, updated_at: longAgo, completed_at: longAgo,
    } as never).execute();
    await sql`INSERT INTO billing_subscriptions (stripe_subscription_id, stripe_customer_id, clerk_user_id, runtime_slot,
      plan_slug, stripe_price_id, status, latest_event_created_at, latest_event_id, updated_at)
      VALUES ('sub_new', ${CUSTOMER}, ${OWNER}, 'primary', 'builder', 'price_1', 'active', ${NOW.toISOString()}, 'evt_n', ${NOW.toISOString()})`.execute(db.executor);
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(1);
    expect(await db.executor.selectFrom('billing_runtime_actions').select(['action', 'reason', 'stripe_subscription_id']).where('action', '=', 'resume').execute())
      .toEqual([{ action: 'resume', reason: 'comp_repaid', stripe_subscription_id: 'sub_new' }]);
  });
});

describe('review fixes (Greptile, layer 5, round 3)', () => {
  it('suspends an expired owner even when a full page of older comps is waiting on resizing computers', async () => {
    const override = (id: string, owner: string, expiresAt: Date) => ({
      id, clerk_user_id: owner, plan_slug: 'builder', status: 'active', max_runtime_slots: 1, included_runtime_slots: 1, addon_runtime_slots: 0,
      default_server_type: 'cpx22', allowed_server_types: '["cpx22"]', reason: 'fleet comp', created_by: STAFF,
      expires_at: expiresAt.toISOString(), created_at: NOW.toISOString(),
    });
    const waiting = Array.from({ length: 100 }, (_, i) => `user_wait${String(i).padStart(3, '0')}`);
    await db.executor.insertInto('user_machines').values(waiting.map((owner, i) => ({
      machine_id: `mach-w${i}`, clerk_user_id: owner, handle: `w${i}`, provisioned_at: NOW.toISOString(), status: 'resizing', substrate: 'vps',
    })) as never).execute();
    await db.executor.insertInto('billing_entitlement_overrides').values(waiting.map((owner, i) =>
      override(`fleet-comp-wait-${i}`, owner, new Date(NOW.getTime() - (200 - i) * 60_000)))).execute();
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-1', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status: 'running', substrate: 'vps',
    } as never).execute();
    await db.executor.insertInto('billing_entitlement_overrides').values(override('fleet-comp-late', OWNER, new Date(NOW.getTime() - 60_000))).execute();

    expect(await suspendExpiredComps(db, NOW)).toEqual({ handled: 1, suspended: 1 });
    expect(await db.executor.selectFrom('billing_runtime_actions').select('machine_id').execute()).toEqual([{ machine_id: 'mach-1' }]);
    // The waiting comps stay pending for when their computers settle.
    expect(await db.executor.selectFrom('billing_entitlement_overrides').select('id').where('revoked_at', 'is', null).execute()).toHaveLength(100);
  });
});

describe('review fixes (Greptile, layer 5, round 4)', () => {
  it('settles stale billing runtime rows all together or not at all', async () => {
    const { settleStaleBillingRuntimeActions } = await import('../../packages/platform/src/billing-runtime-action-store.js');
    for (const [m, owner] of [['mach-a', 'user_owner_a'], ['mach-b', 'user_owner_b']] as const) {
      await db.executor.insertInto('user_machines').values({
        machine_id: m, clerk_user_id: owner, handle: m, provisioned_at: NOW.toISOString(), status: 'suspending', substrate: 'vps',
      } as never).execute();
    }
    const stale = new Date(NOW.getTime() - 60_000).toISOString();
    const row = (id: string, machine: string, extra: Record<string, unknown>) => ({
      id, machine_id: machine, stripe_subscription_id: 'sub_old', action: 'suspend', reason: 'comp_expired', status: 'running',
      execute_after: stale, attempts: 1, lease_expires_at: stale, created_at: stale, updated_at: stale, ...extra,
    });
    await db.executor.insertInto('billing_runtime_actions').values([
      row('bra-cancel', 'mach-a', { cancel_requested_at: stale }),
      row('bra-limit', 'mach-b', { attempts: 5 }),
    ] as never).execute();
    await sql.raw(`CREATE OR REPLACE FUNCTION fail_settle() RETURNS trigger AS $$
      BEGIN IF NEW.status = 'failed' THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`).execute(db.executor);
    await sql.raw('CREATE TRIGGER fail_settle BEFORE UPDATE ON billing_runtime_actions FOR EACH ROW EXECUTE FUNCTION fail_settle()').execute(db.executor);
    await expect(settleStaleBillingRuntimeActions(db, NOW.toISOString())).rejects.toThrow();
    const statuses = async () => (await db.executor.selectFrom('billing_runtime_actions').select(['id', 'status']).orderBy('id').execute());
    expect(await statuses()).toEqual([{ id: 'bra-cancel', status: 'running' }, { id: 'bra-limit', status: 'running' }]);
    await sql.raw('DROP TRIGGER fail_settle ON billing_runtime_actions').execute(db.executor);
    await settleStaleBillingRuntimeActions(db, NOW.toISOString());
    expect(await statuses()).toEqual([{ id: 'bra-cancel', status: 'canceled' }, { id: 'bra-limit', status: 'failed' }]);
  });
});
