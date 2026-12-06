import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { bootstrapFleetAppBuild, bootstrapFleetOwner } from '../../packages/platform/src/fleet-admin/store.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from './free-tier-postgres-helper.js';

/**
 * Spec 2731 §3 (ENG-623) on real PostgreSQL with independent connections, so
 * the bootstrap lock is exercised across platform instances. Fault detected:
 * two instances each seeing "no owner yet" and both creating an owner (or
 * both approving a first build). Without the advisory lock the check-then-
 * insert interleaves across pools and this test sees more than one winner.
 */
describe.skipIf(!freeTierPostgresUrl)('fleet admin bootstrap across real connections', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('fleet_admin', 4); });
  afterAll(async () => { await scoped?.close(); });

  it('lets exactly one concurrent owner bootstrap win across independent pools', async () => {
    const pools = scoped.pools as PlatformDB[];
    const outcomes = await Promise.all(Array.from({ length: 24 }, (_, i) =>
      bootstrapFleetOwner(pools[i % pools.length]!, { clerkUserId: `user_race${i}`, now: new Date() })));
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
    const owners = await pools[0]!.executor.selectFrom('fleet_admin_grants').select('clerk_user_id')
      .where('role', '=', 'owner').where('revoked_at', 'is', null).execute();
    expect(owners).toHaveLength(1);
    const audits = await pools[0]!.executor.selectFrom('fleet_admin_actions').select('action_id')
      .where('type', '=', 'staff.bootstrap_owner').execute();
    expect(audits).toHaveLength(1);
  });

  it('approves exactly one first build across independent pools', async () => {
    const pools = scoped.pools as PlatformDB[];
    const outcomes = await Promise.all(Array.from({ length: 24 }, (_, i) =>
      bootstrapFleetAppBuild(pools[i % pools.length]!, {
        ownerClerkUserId: 'user_owner1', appId: `app-${i}`, buildId: i.toString(16).padStart(64, '0'), now: new Date(),
      })));
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
  });
});

describe.skipIf(!freeTierPostgresUrl)('fleet admin build approval across real connections', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('fleet_admin_builds', 2); });
  afterAll(async () => { await scoped?.close(); });

  it('keeps build approval disabled through the API on every instance', async () => {
    const { createFleetActionService } = await import('../../packages/platform/src/fleet-admin/actions.js');
    const pools = scoped.pools as PlatformDB[];
    await bootstrapFleetOwner(pools[0]!, { clerkUserId: 'user_owner1', now: new Date() });
    const services = pools.map((db) => createFleetActionService({
      db, now: () => new Date(), isStaffCandidate: async () => true, refundMaxMinor: 1, refundDailyMaxMinor: 1, log: () => {},
    }));
    for (const appContext of [{ kind: 'platform_page' as const }, { kind: 'owner' as const, appId: 'matrix-fleet-admin', buildId: 'a'.repeat(64) }]) {
      const actor = {
        actorId: 'user_owner1', provenance: 'clerk-browser' as const, factorAgeMinutes: 1, role: 'owner' as const,
        permissions: [], appContext, features: { panel: true, money: false },
      };
      const results = await Promise.allSettled(services.map((svc) => svc.prepare(actor, {
        action: { type: 'app.approve_build', ownerClerkUserId: 'user_owner1', appId: 'matrix-fleet-admin', buildId: 'b'.repeat(64) },
        reasonCode: 'other', reason: 'release',
      })));
      for (const r of results) expect(r.status === 'rejected' && (r.reason as { code?: string }).code).toBe('forbidden');
    }
  });

  it('serializes the underlying approval write so one live build remains', async () => {
    // The write the approval page will use, run concurrently across instances.
    const { FLEET_ACTION_HANDLERS } = await import('../../packages/platform/src/fleet-admin/action-handlers.js');
    const pools = scoped.pools as PlatformDB[];
    const deps = { db: pools[0]!, now: () => new Date(), isStaffCandidate: async () => true, refundMaxMinor: 1, refundDailyMaxMinor: 1 };
    const results = await Promise.allSettled(['c', 'd', 'e', 'f'].map((x, i) => {
      const action = { type: 'app.approve_build' as const, ownerClerkUserId: 'user_owner2', appId: 'matrix-fleet-admin', buildId: x.repeat(64) };
      const plan = FLEET_ACTION_HANDLERS['app.approve_build'].execute(action, deps);
      if (plan.kind !== 'db') throw new Error('expected a database plan');
      return pools[i % 2]!.transaction((trx) => plan.run(trx, { actorClerkUserId: 'user_owner2' } as never));
    }));
    for (const r of results) expect(r.status).toBe('fulfilled');
    const live = await pools[0]!.executor.selectFrom('fleet_admin_app_builds').select('build_id')
      .where('owner_clerk_user_id', '=', 'user_owner2').where('app_id', '=', 'matrix-fleet-admin').where('revoked_at', 'is', null).execute();
    expect(live).toHaveLength(1);
  });
});

describe.skipIf(!freeTierPostgresUrl)('fleet comp expiry racing a comp extension across real connections', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('fleet_comp_race', 2); });
  afterAll(async () => { await scoped?.close(); });

  it('never leaves a suspension queued when an extension lands while expiry is deciding', async () => {
    const { createFleetActionService } = await import('../../packages/platform/src/fleet-admin/actions.js');
    const { suspendExpiredComps } = await import('../../packages/platform/src/fleet-admin/comp-expiry.js');
    const [expiryDb, staffDb] = scoped.pools as [PlatformDB, PlatformDB];
    const owner = 'user_lapsed1';
    const t0 = new Date();
    await expiryDb.executor.insertInto('billing_entitlements').values({
      clerk_user_id: owner, source: 'stripe', plan_slug: 'builder', status: 'canceled', max_runtime_slots: 1, included_runtime_slots: 1,
      addon_runtime_slots: 0, default_server_type: 'cpx22', allowed_server_types: '[]', effective_from: t0.toISOString(), updated_at: t0.toISOString(),
    } as never).execute();
    await expiryDb.executor.insertInto('user_machines').values({
      machine_id: 'mach-race', clerk_user_id: owner, handle: 'racer', provisioned_at: t0.toISOString(), status: 'running', substrate: 'vps',
    } as never).execute();
    await expiryDb.executor.insertInto('billing_entitlement_overrides').values({
      id: 'fleet-comp-race1', clerk_user_id: owner, plan_slug: 'builder', status: 'active', max_runtime_slots: 1, included_runtime_slots: 1,
      addon_runtime_slots: 0, default_server_type: 'cpx22', allowed_server_types: '[]', reason: 'comp', created_by: 'user_staff1',
      expires_at: new Date(t0.getTime() - 1000).toISOString(), revoked_at: null, created_at: t0.toISOString(),
    } as never).execute();
    const staff = createFleetActionService({
      db: staffDb, now: () => new Date(), isStaffCandidate: async () => true, refundMaxMinor: 1, refundDailyMaxMinor: 1, log: () => {},
    });
    const actor = {
      actorId: 'user_staff1', provenance: 'clerk-browser' as const, factorAgeMinutes: 1, role: 'billing' as const, permissions: [],
      appContext: { kind: 'owner' as const, appId: 'matrix-fleet-admin', buildId: 'a'.repeat(64) }, features: { panel: true, money: true },
    };
    const prepared = await staff.prepare(actor, {
      action: { type: 'billing.add_month', clerkUserId: owner, mode: 'comp_override' }, reasonCode: 'billing_error', reason: 'extend',
    });
    let extension: Promise<unknown> | undefined;
    // Expiry has just decided "no paid access"; the extension now runs on another connection.
    await suspendExpiredComps(expiryDb, new Date(), {
      afterAccessCheck: async () => {
        extension = staff.execute(actor, prepared.actionId, { idempotencyKey: '45454545-4545-4545-8545-454545454545' });
        // Give the extension every chance to finish before expiry queues its suspension.
        await Promise.race([extension, new Promise((resolve) => setTimeout(resolve, 1_500))]);
      },
    });
    await extension;
    const open = await expiryDb.executor.selectFrom('billing_runtime_actions').select(['action', 'status'])
      .where('machine_id', '=', 'mach-race').where('action', '=', 'suspend').where('status', 'in', ['queued', 'running']).execute();
    expect(open).toEqual([]);
  });
});

describe.skipIf(!freeTierPostgresUrl)('fleet comp expiry racing a resize across real connections', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('fleet_comp_resize', 2); });
  afterAll(async () => { await scoped?.close(); });

  it('never revokes an expired comp without its suspension when a resize claims the machine mid-decision (Nima)', async () => {
    const { suspendExpiredComps } = await import('../../packages/platform/src/fleet-admin/comp-expiry.js');
    const { claimRunningUserMachineResize } = await import('../../packages/platform/src/database/user-machine-lifecycle.js');
    const [expiryDb, resizeDb] = scoped.pools as [PlatformDB, PlatformDB];
    const owner = 'user_lapsed2';
    const t0 = new Date();
    await expiryDb.executor.insertInto('billing_entitlements').values({
      clerk_user_id: owner, source: 'stripe', plan_slug: 'builder', status: 'canceled', max_runtime_slots: 1, included_runtime_slots: 1,
      addon_runtime_slots: 0, default_server_type: 'cpx22', allowed_server_types: '[]', effective_from: t0.toISOString(), updated_at: t0.toISOString(),
    } as never).execute();
    await expiryDb.executor.insertInto('user_machines').values({
      machine_id: 'mach-resize', clerk_user_id: owner, handle: 'resizer', provisioned_at: t0.toISOString(), status: 'running', substrate: 'vps',
      hetzner_server_id: 4242,
    } as never).execute();
    await expiryDb.executor.insertInto('billing_entitlement_overrides').values({
      id: 'fleet-comp-resize1', clerk_user_id: owner, plan_slug: 'builder', status: 'active', max_runtime_slots: 1, included_runtime_slots: 1,
      addon_runtime_slots: 0, default_server_type: 'cpx22', allowed_server_types: '[]', reason: 'comp', created_by: 'user_staff1',
      expires_at: new Date(t0.getTime() - 1000).toISOString(), revoked_at: null, created_at: t0.toISOString(),
    } as never).execute();
    let resize: Promise<unknown> | undefined;
    const result = await suspendExpiredComps(expiryDb, new Date(), {
      afterAccessCheck: async () => {
        resize = claimRunningUserMachineResize(resizeDb, 'mach-resize', 4242, new Date().toISOString(), 'cpx32');
        // Give the resize every chance to commit before expiry lists the machines.
        await Promise.race([resize, new Promise((resolve) => setTimeout(resolve, 1_000))]);
      },
    });
    await resize;
    const comp = await expiryDb.executor.selectFrom('billing_entitlement_overrides').select('revoked_at').where('id', '=', 'fleet-comp-resize1').executeTakeFirstOrThrow();
    const queued = await expiryDb.executor.selectFrom('billing_runtime_actions').select('id')
      .where('machine_id', '=', 'mach-resize').where('action', '=', 'suspend').execute();
    // Revoked only together with a queued suspension; otherwise still pending for the next pass.
    expect(comp.revoked_at === null || queued.length === 1).toBe(true);
    expect(result.suspended + (comp.revoked_at === null ? 1 : 0)).toBeGreaterThanOrEqual(1);
  });
});

describe.skipIf(!freeTierPostgresUrl)('comp runtime work and subscription webhooks across real connections', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('fleet_comp_lock_order', 2); });
  afterAll(async () => { await scoped?.close(); });

  it('finishing a cancelled comp resume never deadlocks with a webhook holding the owner billing lock', async () => {
    const { finishCompRuntimeAction } = await import('../../packages/platform/src/fleet-admin/comp-expiry.js');
    const { withAccountDeletionOwnerLock } = await import('../../packages/platform/src/account-deletion/admission.js');
    const { cancelOutstandingBillingRuntimeActions } = await import('../../packages/platform/src/billing-runtime-action-store.js');
    const [compDb, webhookDb] = scoped.pools as [PlatformDB, PlatformDB];
    const owner = 'user_lockorder1';
    const t0 = new Date();
    await compDb.executor.insertInto('user_machines').values({
      machine_id: 'mach-lock', clerk_user_id: owner, handle: 'locker', provisioned_at: t0.toISOString(), status: 'resuming', substrate: 'vps',
    } as never).execute();
    await compDb.executor.insertInto('billing_runtime_actions').values({
      id: 'bra-lock', machine_id: 'mach-lock', stripe_subscription_id: 'sub_lock', action: 'resume', reason: 'comp_repaid', status: 'running',
      execute_after: t0.toISOString(), attempts: 1, lease_expires_at: new Date(t0.getTime() + 60_000).toISOString(),
      created_at: t0.toISOString(), updated_at: t0.toISOString(),
    } as never).execute();
    let holding!: () => void;
    const held = new Promise<void>((resolve) => { holding = resolve; });
    let finish: Promise<unknown> | undefined;
    // The webhook takes the owner billing lock, the comp finish starts, then the webhook locks the action row.
    const webhook = withAccountDeletionOwnerLock(webhookDb, owner, async (trx) => {
      holding();
      await new Promise((resolve) => setTimeout(resolve, 500));
      return cancelOutstandingBillingRuntimeActions(trx, 'sub_lock', 'resume', new Date().toISOString());
    });
    await held;
    finish = finishCompRuntimeAction(compDb, { id: 'bra-lock', machineId: 'mach-lock', action: 'resume', stripeSubscriptionId: 'sub_lock' }, new Date(), true);
    await expect(Promise.all([webhook, finish])).resolves.toBeDefined();
  });
});
