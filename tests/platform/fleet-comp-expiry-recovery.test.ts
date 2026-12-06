import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FleetRole } from '../../packages/contracts/src/fleet-admin.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import type { FleetStripeActions } from '../../packages/platform/src/fleet-admin/action-handlers.js';
import { startFleetActionWorker } from '../../packages/platform/src/fleet-admin/wiring.js';
import { reconcileCompRuntimeActions, suspendExpiredComps } from '../../packages/platform/src/fleet-admin/comp-expiry.js';
import { dispatchBillingRuntimeActions } from '../../packages/platform/src/billing-runtime-actions.js';
import { createFleetActionService } from '../../packages/platform/src/fleet-admin/actions.js';
import type { FleetActor } from '../../packages/platform/src/fleet-admin/auth.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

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

/**
 * Spec 2731 layer 5 (ENG-623): comp expiry and the recovery of comp
 * suspend/resume work. Faults detected: a lapsed owner kept running after a
 * comp, a paying owner left suspended, an interrupted or cancelled suspend or
 * resume that leaves the computer in a state the owner is not paying for, and
 * a pending comp or stale row that blocks other owners. Split out of
 * fleet-admin-actions.test.ts to keep both suites focused.
 */

describe('comp expiry for lapsed owners', () => {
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

describe('dispatcher recheck of comp suspensions', () => {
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

describe('repaid owners', () => {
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

/**
 * Lock order (Greptile, layer 5, round 5): subscription webhooks take the
 * owner's billing lock, then lock billing runtime action rows. Comp work must
 * take them in the same order, billing lock first, or the two can deadlock.
 * A trigger records, at every update of an action row, whether this session
 * already holds that owner's billing lock.
 */
describe('comp work takes the owner billing lock before action rows', () => {
  async function auditLockOrder() {
    await sql.raw(`CREATE TABLE lock_audit (action_id TEXT, held BOOLEAN)`).execute(db.executor);
    await sql.raw(`CREATE OR REPLACE FUNCTION audit_lock_order() RETURNS trigger AS $$
      DECLARE owner TEXT; k BIGINT; held BOOLEAN;
      BEGIN
        SELECT clerk_user_id INTO owner FROM user_machines WHERE machine_id = NEW.machine_id;
        k := hashtextextended('billing-owner:' || owner, 0);
        SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
          AND classid = ((k >> 32) & 4294967295)::oid AND objid = (k & 4294967295)::oid) INTO held;
        INSERT INTO lock_audit VALUES (NEW.id, held);
        RETURN NEW;
      END $$ LANGUAGE plpgsql`).execute(db.executor);
    await sql.raw('CREATE TRIGGER audit_lock_order BEFORE UPDATE ON billing_runtime_actions FOR EACH ROW EXECUTE FUNCTION audit_lock_order()').execute(db.executor);
    return async () => (await sql<{ held: boolean }>`SELECT held FROM lock_audit`.execute(db.executor)).rows.map((r) => r.held);
  }
  async function owner(status: string) {
    await sql`INSERT INTO billing_entitlements (clerk_user_id, source, plan_slug, status, max_runtime_slots, included_runtime_slots,
      addon_runtime_slots, default_server_type, allowed_server_types, effective_from, updated_at)
      VALUES (${OWNER}, 'stripe', 'builder', 'canceled', 1, 1, 0, 'cpx22', '["cpx22"]', ${NOW.toISOString()}, ${NOW.toISOString()})`.execute(db.executor);
    await db.executor.insertInto('user_machines').values({
      machine_id: 'mach-1', clerk_user_id: OWNER, handle: 'alice', provisioned_at: NOW.toISOString(), status, substrate: 'vps',
    } as never).execute();
  }
  const running = (id: string, extra: Record<string, unknown> = {}) => db.executor.insertInto('billing_runtime_actions').values({
    id, machine_id: 'mach-1', stripe_subscription_id: 'sub_old', action: 'resume', reason: 'comp_repaid', status: 'running',
    execute_after: NOW.toISOString(), attempts: 1, lease_expires_at: new Date(NOW.getTime() + 60_000).toISOString(),
    created_at: NOW.toISOString(), updated_at: NOW.toISOString(), ...extra,
  } as never).execute();

  it('finishing a cancelled comp resume', async () => {
    const { finishCompRuntimeAction } = await import('../../packages/platform/src/fleet-admin/comp-expiry.js');
    await owner('resuming');
    await running('bra-r');
    const audit = await auditLockOrder();
    await finishCompRuntimeAction(db, { id: 'bra-r', machineId: 'mach-1', action: 'resume', stripeSubscriptionId: 'sub_old' }, NOW, true);
    const held = await audit();
    expect(held.length).toBeGreaterThan(0);
    expect(held.every(Boolean)).toBe(true);
  });

  it('repairing a machine whose comp action died on its last attempt', async () => {
    await owner('resuming');
    await running('bra-r', { attempts: 5, lease_expires_at: new Date(NOW.getTime() - 60_000).toISOString() });
    const audit = await auditLockOrder();
    expect(await reconcileCompRuntimeActions(db, NOW)).toBe(1);
    const held = await audit();
    expect(held.length).toBeGreaterThan(0);
    expect(held.every(Boolean)).toBe(true);
  });
});
