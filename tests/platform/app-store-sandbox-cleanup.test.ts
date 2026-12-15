import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import { removeEndedSandboxComputers } from '../../packages/platform/src/app-store/sandbox-cleanup.js';
import type { CustomerVpsService } from '../../packages/platform/src/customer-vps-types.js';
import { upsertBillingOverride, type PlatformDB } from '../../packages/platform/src/db.js';
import { createAppStoreBuildWorld, DAY, NOW, OWNER, type AppStoreBuildWorld } from './app-store-build-world.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

/**
 * Sandbox computers (spec 2796): App Review and team test accounts buy in
 * sandbox and see a real computer build, which is tagged with the purchase's
 * environment and removed 24 h after the test subscription ends, through the
 * normal delete path. Removal deletes a server, so each guard is checked on
 * its own. Faults detected: test accounts keeping real servers billing after
 * their test plan ended; a sandbox computer removed before the 24 h, or while
 * its plan still runs; a Production computer, an untagged one, one of an
 * account no longer on the test allowlist, or one its owner still has access
 * to from another source, removed.
 */

const OTHER = 'user_appstore_production';
const SERVER_ID = 4242;
/** The sandbox period's end in `transactionPayload`. */
const PERIOD_END = NOW.getTime() + 30 * DAY;

describe('Sandbox computer cleanup', () => {
  let db: PlatformDB;
  let world: AppStoreBuildWorld;
  let logs: Array<Record<string, unknown>>;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    world = await createAppStoreBuildWorld(db);
    logs = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      const line = String(chunk);
      if (line.startsWith('{"severity"')) logs.push(JSON.parse(line) as Record<string, unknown>);
      return true;
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await destroyTestPlatformDb(db);
  });

  /** A computer bought in `environment` and built; the build job gave it a server. */
  async function builtComputer(environment: 'Sandbox' | 'Production', owner = OWNER) {
    if (environment === 'Sandbox') world.config.sandboxAllowlist.add(owner);
    const platform = world.platformInstance();
    expect((await world.buyStarter('region_ash', { environment }, owner, owner)).body.status).toBe('active');
    expect((await world.retry(platform.journeyRoutes, owner)).status).toBe(200);
    const [machine] = await world.machines(owner);
    await db.executor.updateTable('user_machines').set({ hetzner_server_id: SERVER_ID, status: 'running' })
      .where('machine_id', '=', machine!.machineId).execute();
    return { ...platform, machineId: machine!.machineId };
  }

  /** Apple's word that the plan expired, recorded a minute after its period ended; returns when. */
  async function expire(environment: 'Sandbox' | 'Production', owner = OWNER): Promise<number> {
    const at = PERIOD_END + 60_000;
    await world.applyFromApple({ environment, signedDate: at }, { owner, at: new Date(at) });
    return at;
  }

  /** Apple's word that the plan was refunded, two days in; returns when. */
  async function refund(environment: 'Sandbox' | 'Production', owner = OWNER): Promise<number> {
    const at = NOW.getTime() + 2 * DAY;
    await world.applyFromApple({ environment, signedDate: at, revocationDate: at, revocationReason: 0 }, { owner, at: new Date(at) });
    return at;
  }

  const sweep = (customerVps: Pick<CustomerVpsService, 'delete'>, at: number) =>
    removeEndedSandboxComputers({ db, env: world.env, config: world.config, customerVps }, new Date(at));
  const tags = () => db.executor.selectFrom('app_store_machines')
    .select(['machine_id', 'clerk_user_id', 'original_transaction_id', 'environment']).execute();

  it.each([['expired', expire], ['was refunded', refund]] as const)(
    'removes a sandbox computer 24 h after its test plan %s, and not before',
    async (_ended, end) => {
      const { customerVpsService, hetzner, machineId } = await builtComputer('Sandbox');
      expect(await tags()).toEqual([
        { machine_id: machineId, clerk_user_id: OWNER, original_transaction_id: '2000000900000001', environment: 'Sandbox' },
      ]);
      // While the plan runs, the computer stays, however long.
      expect(await sweep(customerVpsService, NOW.getTime() + DAY + 60_000)).toBe(0);

      const endedAt = await end('Sandbox');
      expect(await sweep(customerVpsService, endedAt + DAY - 60_000)).toBe(0);
      expect(await world.machines()).toHaveLength(1);
      expect(hetzner.deleteServer).not.toHaveBeenCalled();

      expect(await sweep(customerVpsService, endedAt + DAY)).toBe(1);
      expect(await world.machines()).toEqual([]);
      expect(hetzner.deleteServer).toHaveBeenCalledWith(SERVER_ID);
      expect(logs).toContainEqual(expect.objectContaining({
        event: 'app_store.sandbox_computer_removed', machineId, clerkUserId: OWNER, alert: 'support',
      }));
      // Removed once: a later run finds nothing, and tries no second delete.
      expect(await sweep(customerVpsService, endedAt + 2 * DAY)).toBe(0);
      expect(logs.filter((entry) => entry.event === 'app_store.sandbox_computer_remove_failed')).toEqual([]);
    },
  );

  it('never removes a computer bought in Production', async () => {
    const { customerVpsService, hetzner } = await builtComputer('Production', OTHER);
    expect(await tags()).toMatchObject([{ clerk_user_id: OTHER, environment: 'Production' }]);
    const endedAt = await expire('Production', OTHER);

    expect(await sweep(customerVpsService, endedAt + 7 * DAY)).toBe(0);
    expect(await world.machines(OTHER)).toHaveLength(1);
    expect(hetzner.deleteServer).not.toHaveBeenCalled();
  });

  it.each([
    ['built before computers were tagged', async () => {
      await db.executor.deleteFrom('app_store_machines').execute();
    }],
    ['tagged with another environment (an Xcode test build)', async () => {
      await db.executor.updateTable('app_store_machines').set({ environment: 'Xcode' }).execute();
    }],
    ['of an account no longer on the test allowlist', async () => {
      // Another test account stays listed, so the sweep still runs.
      world.config.sandboxAllowlist.delete(OWNER);
      world.config.sandboxAllowlist.add(OTHER);
    }],
    ['whose owner can still run it through a support override', async () => {
      await upsertBillingOverride(db, {
        id: 'override_tester', clerkUserId: OWNER, planSlug: 'internal', status: 'active',
        maxRuntimeSlots: 1, includedRuntimeSlots: 1, addonRuntimeSlots: 0,
        defaultServerType: 'cpx21', allowedServerTypes: ['cpx21'], reason: 'team testing', createdBy: 'ops-user',
        expiresAt: new Date(PERIOD_END + 60 * DAY).toISOString(), revokedAt: null, createdAt: NOW.toISOString(),
      });
    }],
  ])('keeps an ended sandbox computer %s', async (_case, arrange) => {
    const { customerVpsService, hetzner } = await builtComputer('Sandbox');
    const endedAt = await expire('Sandbox');
    await arrange();

    expect(await sweep(customerVpsService, endedAt + 7 * DAY)).toBe(0);
    expect(await world.machines()).toHaveLength(1);
    expect(hetzner.deleteServer).not.toHaveBeenCalled();
  });

  it('keeps a sandbox computer while Apple retries the payment', async () => {
    const { customerVpsService } = await builtComputer('Sandbox');
    // Billing retry gives no access, but the plan has not ended: Apple may still collect.
    await db.executor.updateTable('app_store_subscriptions').set({ status: 'billing_retry', updated_at: new Date(PERIOD_END) }).execute();
    await db.executor.updateTable('billing_entitlements').set({ status: 'past_due', grace_period_ends_at: null }).execute();

    expect(await sweep(customerVpsService, PERIOD_END + 7 * DAY)).toBe(0);
    expect(await world.machines()).toHaveLength(1);
  });

  it('tells support when a removal fails, and tries again on the next run', async () => {
    const { machineId } = await builtComputer('Sandbox');
    const endedAt = await expire('Sandbox');
    const failing = { delete: vi.fn().mockRejectedValueOnce(new Error('provider down')) };

    expect(await sweep(failing, endedAt + DAY)).toBe(0);
    expect(logs).toContainEqual(expect.objectContaining({
      event: 'app_store.sandbox_computer_remove_failed', machineId, alert: 'support',
    }));
    failing.delete.mockResolvedValueOnce({ deleted: true, machineId, status: 'deleted' });
    expect(await sweep(failing, endedAt + DAY + 60 * 60 * 1000)).toBe(1);
    expect(failing.delete.mock.calls).toEqual([[machineId], [machineId]]);
  });

  it('drops the tags with the account', async () => {
    const { customerVpsService, machineId } = await builtComputer('Sandbox');
    // Account deletion removes the computer first.
    await customerVpsService.delete(machineId);
    await eraseOwnerPlatformData(db, OWNER);
    expect(await tags()).toEqual([]);
  });
});
