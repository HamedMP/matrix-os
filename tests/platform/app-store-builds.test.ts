import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BillingEntitlement } from '../../packages/platform/src/billing.js';
import {
  getActiveUserMachineByClerkId,
  insertUserMachine,
  upsertBillingCustomer,
  upsertBillingEntitlement,
  upsertBillingSubscription,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { resolveEffectiveBillingEntitlement } from '../../packages/platform/src/runtime-entitlement.js';
import { createAppStoreBuildWorld, DAY, NOW, OWNER, type AppStoreBuildWorld } from './app-store-build-world.js';
import { createTestConfig } from './customer-vps-service-test-helper.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

/**
 * The computer an App Store plan pays for (spec 2796, J1–J4), through the
 * real purchase routes, journey routes, journey provisioner and customer VPS
 * service; only Apple and Hetzner are faked. Faults detected: a paid owner
 * sent to the web to finish setup, a computer built outside the region the
 * owner chose or with another region's server type (also when Apple's
 * notification arrives before the app's post), a plan change moving the
 * computer's region, a build started (or a
 * region guessed) when the purchase named none, a region taken that the plan
 * is not sold in, a second computer from later purchase events, and a build
 * for a purchase that is pending or refused. Racing retries:
 * app-store-builds-postgres.test.ts.
 */

const OTHER = 'user_appstore_other';
const FREE_OWNER = 'user_appstore_free';

describe('App Store builds', () => {
  let db: PlatformDB;
  let world: AppStoreBuildWorld;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    world = await createAppStoreBuildWorld(db);
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('builds the computer an App Store plan pays for, in the region chosen before the purchase (J1)', async () => {
    const { journeyRoutes } = world.platformInstance();
    expect((await world.buyStarter('region_ash')).body.status).toBe('active');

    // App Store plans take no install choices in the app: the build starts there.
    expect(await world.journey(journeyRoutes)).toMatchObject({ phase: 'install_choices_required', nextAction: { kind: 'start_provision' } });
    expect(await world.retry(journeyRoutes)).toMatchObject({ status: 200, body: { status: 'started', journey: { phase: 'provisioning' } } });
    // Ashburn's Starter shape, not Falkenstein's.
    expect(await getActiveUserMachineByClerkId(db, OWNER, 'primary')).toMatchObject({
      location: 'ash', serverType: 'cpx21', status: 'provisioning',
    });
    expect(await resolveEffectiveBillingEntitlement(db, OWNER, world.clock, 'primary', world.env)).toMatchObject({
      source: 'app_store', defaultServerType: 'cpx21',
    });
  });

  it('builds in the purchase\'s region whichever path asks for the computer', async () => {
    const { customerVpsService } = world.platformInstance();
    await world.buyStarter('region_hil');

    await customerVpsService.provision({ handle: 'appstore-buyer', clerkUserId: OWNER, runtimeSlot: 'primary', location: 'fsn1' });

    expect(await getActiveUserMachineByClerkId(db, OWNER, 'primary')).toMatchObject({ location: 'hil', serverType: 'cpx21' });
  });

  /** Applies what Apple holds for a transaction: the step notifications, claims and the reconciler share. */
  it('builds in the chosen region when Apple tells us of the purchase before the app does', async () => {
    const { journeyRoutes } = world.platformInstance();
    expect((await world.post('/app-store/intents', { kind: 'plan', planSlug: 'matrix_starter', regionSlug: 'region_hil' })).status).toBe(201);

    await world.applyFromApple({ productId: 'com.matrixos.mobile.plan.starter.monthly' });

    expect(await world.journey(journeyRoutes)).toMatchObject({ nextAction: { kind: 'start_provision' } });
    expect((await world.retry(journeyRoutes)).status).toBe(200);
    expect(await getActiveUserMachineByClerkId(db, OWNER, 'primary')).toMatchObject({ location: 'hil', serverType: 'cpx21' });
  });

  it('keeps the computer in its region when a plan change names another', async () => {
    await world.buyStarter('region_hel1');
    // Change plan (J8): the intent names the subscription StoreKit holds, and a region.
    expect((await world.post('/app-store/intents', {
      kind: 'plan', planSlug: 'matrix_builder', regionSlug: 'region_ash', originalTransactionId: '2000000900000001',
    })).status).toBe(201);

    await world.applyFromApple({
      transactionId: '2000000900000003', productId: 'com.matrixos.mobile.plan.builder.monthly',
      purchaseDate: NOW.getTime() + DAY, expiresDate: NOW.getTime() + 31 * DAY,
    });

    expect(await db.executor.selectFrom('app_store_subscriptions').select(['plan_slug', 'region_slug']).execute())
      .toEqual([{ plan_slug: 'matrix_builder', region_slug: 'region_hel1' }]);
    // Helsinki's Builder size, not Ashburn's.
    expect(await resolveEffectiveBillingEntitlement(db, OWNER, world.clock, 'primary', world.env)).toMatchObject({
      planSlug: 'matrix_builder', defaultServerType: 'cpx42',
    });
  });

  it('asks for a region when the purchase came without one, and takes only a region the plan is sold in', async () => {
    world.env.MATRIX_RUNTIME_CATALOG_JSON = JSON.stringify({ profiles: [
      { sku: 'starter', label: 'Starter', provider: 'hetzner', serverType: 'cpx22', vcpu: 2, memoryGb: 4, diskGb: 80, regionSlug: 'region_hel1', active: true },
      { sku: 'starter', label: 'Starter', provider: 'hetzner', serverType: 'cpx21', vcpu: 3, memoryGb: 4, diskGb: 80, regionSlug: 'region_hil', active: false },
    ] });
    const { journeyRoutes } = world.platformInstance();
    // Bought on another device, or after the intent expired: nothing names the region.
    expect((await world.buyStarter(null)).body.status).toBe('active');

    expect(await world.journey(journeyRoutes)).toMatchObject({ phase: 'install_choices_required', nextAction: { kind: 'choose_region' } });
    expect(await world.retry(journeyRoutes)).toMatchObject({ status: 409, body: { error: 'region_required' } });
    expect(await world.machines()).toEqual([]);

    expect((await world.post('/app-store/region', { regionSlug: 'region_mars' })).status).toBe(400);
    expect(await world.post('/app-store/region', { regionSlug: 'region_hil' })).toMatchObject({ status: 409, body: { code: 'capacity_unavailable' } });
    expect(await world.post('/app-store/region', { regionSlug: 'region_hel1' })).toMatchObject({ status: 200, body: { regionSlug: 'region_hel1' } });
    // The first choice stands.
    expect(await world.post('/app-store/region', { regionSlug: 'region_ash' })).toMatchObject({ status: 200, body: { regionSlug: 'region_hel1' } });
    // Only an owner the App Store bills has a region to choose.
    expect(await world.post('/app-store/region', { regionSlug: 'region_hel1' }, OTHER)).toMatchObject({ body: { code: 'unavailable' } });

    // At once: the refused retry started nothing, so it holds back no retry.
    expect(await world.journey(journeyRoutes)).toMatchObject({ nextAction: { kind: 'start_provision' } });
    expect((await world.retry(journeyRoutes)).status).toBe(200);
    expect(await getActiveUserMachineByClerkId(db, OWNER, 'primary')).toMatchObject({ location: 'hel1', serverType: 'cpx22' });
  });

  it('starts no second computer for later purchase events', async () => {
    const { journeyRoutes } = world.platformInstance();
    await world.buyStarter('region_ash');
    expect((await world.retry(journeyRoutes)).status).toBe(200);

    // The app posting the purchase again, and Apple's renewal, change the plan's period only.
    expect((await world.buyStarter(null)).status).toBe(200);
    expect((await world.buyStarter(null, {
      transactionId: '2000000900000002', purchaseDate: NOW.getTime() + 29 * DAY, expiresDate: NOW.getTime() + 60 * DAY,
    })).body.status).toBe('active');
    world.clock = new Date(NOW.getTime() + 60_000);
    expect(await world.retry(journeyRoutes)).toMatchObject({ status: 200, body: { status: 'in_progress' } });
    expect(await world.machines()).toHaveLength(1);
  });

  it('starts no build for a purchase that is pending or refused', async () => {
    const { journeyRoutes } = world.platformInstance();
    // A free owner's purchase waits for support until free-to-paid upgrades ship (ENG-606).
    await upsertBillingEntitlement(db, buildFreeEntitlement(FREE_OWNER, NOW));
    const freePurchase = { transactionId: '2000000900000301', originalTransactionId: '2000000900000301' };
    expect((await world.buyStarter(null, freePurchase, FREE_OWNER, FREE_OWNER)).body.status).toBe('pending');
    expect(await world.journey(journeyRoutes, FREE_OWNER)).not.toMatchObject({ nextAction: { kind: 'start_provision' } });
    expect(await world.post('/app-store/region', { regionSlug: 'region_ash' }, FREE_OWNER)).toMatchObject({ body: { code: 'unavailable' } });
    expect(await world.retry(journeyRoutes, FREE_OWNER)).toMatchObject({ status: 402, body: { error: 'billing_required' } });
    expect(await world.machines(FREE_OWNER)).toEqual([]);

    // Another account posting this owner's purchase is refused, and gets no computer from it.
    await world.buyStarter('region_ash');
    expect((await world.buyStarter(null, {}, OTHER)).body.code).toBe('linked_to_another_account');
    expect(await world.journey(journeyRoutes, OTHER)).toMatchObject({ phase: 'plan_required' });
    expect(await world.retry(journeyRoutes, OTHER)).toMatchObject({ status: 402, body: { error: 'billing_required' } });
    expect(await world.machines(OTHER)).toEqual([]);
  });

  it.each([
    ['expired while Apple could not be reached', { expires_at: new Date(NOW.getTime() - 60_000) }],
    ['refunded', { status: 'revoked' as const }],
    ['in billing retry', { status: 'billing_retry' as const }],
    ['past its grace period', { status: 'grace_period' as const, expires_at: new Date(NOW.getTime() - DAY), grace_expires_at: new Date(NOW.getTime() - 60_000) }],
  ])('builds nothing for a plan %s, whatever the entitlement still says', async (_state, subscription) => {
    const { journeyRoutes } = world.platformInstance();
    await world.buyStarter('region_ash');
    // Only the subscription row knows: Apple's answer never reached the entitlement
    // (Apple's API down past expiry, or an account taken off the sandbox allowlist).
    await db.executor.updateTable('app_store_subscriptions').set(subscription).execute();

    expect(await world.journey(journeyRoutes)).toMatchObject({ phase: 'plan_required' });
    expect(await world.retry(journeyRoutes)).toMatchObject({ status: 402, body: { error: 'billing_required' } });
    expect(await world.machines()).toEqual([]);
  });

  it('builds for a plan in Apple\'s grace period', async () => {
    const { journeyRoutes } = world.platformInstance();
    await world.buyStarter('region_ash');
    await db.executor.updateTable('app_store_subscriptions').set({
      status: 'grace_period', grace_expires_at: new Date(NOW.getTime() + 6 * DAY),
    }).execute();

    expect(await world.journey(journeyRoutes)).toMatchObject({ nextAction: { kind: 'start_provision' } });
    expect((await world.retry(journeyRoutes)).status).toBe(200);
    expect(await world.machines()).toHaveLength(1);
  });

  it('takes no region for a plan whose computer already runs', async () => {
    const { journeyRoutes } = world.platformInstance();
    await world.buyStarter('region_ash');
    expect((await world.retry(journeyRoutes)).status).toBe(200);
    // A computer built before regions were stored (or taken over from Stripe) has none on the subscription.
    await db.executor.updateTable('app_store_subscriptions').set({ region_slug: null }).execute();

    // The same answer as for an owner with no region to choose.
    expect(await world.post('/app-store/region', { regionSlug: 'region_hil' })).toMatchObject({ body: { code: 'unavailable' } });
    expect(await db.executor.selectFrom('app_store_subscriptions').select('region_slug').executeTakeFirst()).toEqual({ region_slug: null });
    expect(await resolveEffectiveBillingEntitlement(db, OWNER, world.clock, 'primary', world.env)).toMatchObject({ defaultServerType: 'cpx21' });
    expect(await world.machines()).toMatchObject([{ location: 'ash' }]);
  });

  it('takes a region when the owner\'s only computer is a staff preview', async () => {
    const { journeyRoutes } = world.platformInstance();
    await insertUserMachine(db, {
      machineId: '7f6a8164-845c-4960-bc65-036d66592db9', clerkUserId: OWNER, handle: 'pr-551', runtimeSlot: 'pr-551',
      provisioningClass: 'preview', status: 'running', provisionedAt: NOW.toISOString(),
    });
    expect((await world.buyStarter(null)).body.status).toBe('active');

    expect(await world.post('/app-store/region', { regionSlug: 'region_hil' })).toMatchObject({ status: 200, body: { regionSlug: 'region_hil' } });
    expect((await world.retry(journeyRoutes)).status).toBe(200);
    expect(await getActiveUserMachineByClerkId(db, OWNER, 'primary')).toMatchObject({ location: 'hil' });
  });

  it('asks support when the plan is no longer sold in the region it was bought for', async () => {
    const { journeyRoutes } = world.platformInstance();
    await world.buyStarter('region_ash');
    world.env.MATRIX_RUNTIME_CATALOG_JSON = JSON.stringify({ profiles: [
      { sku: 'starter', label: 'Starter', provider: 'hetzner', serverType: 'cpx21', vcpu: 2, memoryGb: 4, diskGb: 80, regionSlug: 'region_ash', active: false },
      { sku: 'starter', label: 'Starter', provider: 'hetzner', serverType: 'cpx22', vcpu: 2, memoryGb: 4, diskGb: 80, regionSlug: 'region_fsn1', active: true },
    ] });
    // The renewal derives the entitlement from today's catalog, which no longer sells Starter in Ashburn.
    await world.applyFromApple({
      transactionId: '2000000900000002', productId: 'com.matrixos.mobile.plan.starter.monthly',
      purchaseDate: NOW.getTime() - 1000, expiresDate: NOW.getTime() + 31 * DAY,
    });

    expect(await world.retry(journeyRoutes)).toMatchObject({ status: 409, body: { error: 'support_required' } });
    expect(await world.machines()).toEqual([]);
  });

  it('builds a Stripe owner\'s computer from Stripe when their sandbox purchase was refused', async () => {
    const { journeyRoutes } = world.platformInstance();
    world.config.sandboxAllowlist.add(OWNER);
    world.env.STRIPE_PRICE_MATRIX_BUILDER_MONTHLY = 'price_builder_monthly';
    const at = NOW.toISOString();
    await upsertBillingCustomer(db, { clerkUserId: OWNER, stripeCustomerId: 'cus_appstore', createdAt: at, updatedAt: at });
    await upsertBillingSubscription(db, {
      clerkUserId: OWNER, stripeCustomerId: 'cus_appstore', stripeSubscriptionId: 'sub_appstore', runtimeSlot: 'primary',
      planSlug: 'matrix_builder', stripePriceId: 'price_builder_monthly', billingInterval: 'monthly', status: 'active',
      currentPeriodEnd: new Date(NOW.getTime() + 30 * DAY).toISOString(), gracePeriodEndsAt: null,
      latestEventCreatedAt: at, latestEventId: 'evt_appstore', updatedAt: at,
    });
    await upsertBillingEntitlement(db, stripeEntitlement(OWNER));
    // A Stripe owner gets no intent, so the sandbox purchase arrives on its own and is refused.
    expect((await world.post('/app-store/intents', { kind: 'plan', planSlug: 'matrix_starter', regionSlug: 'region_ash' })).status).toBe(409);
    expect((await world.buyStarter(null, { environment: 'Sandbox' })).body.code).toBe('billed_elsewhere');
    expect(await world.post('/app-store/region', { regionSlug: 'region_ash' })).toMatchObject({ body: { code: 'unavailable' } });

    expect(await world.retry(journeyRoutes)).toMatchObject({ status: 200 });
    const stripe = await resolveEffectiveBillingEntitlement(db, OWNER, world.clock, 'primary', world.env);
    expect(stripe).toMatchObject({ source: 'stripe' });
    // Stripe's size in the platform's default location: nothing of the refused purchase.
    expect(await world.machines()).toMatchObject([{ location: createTestConfig().location, serverType: stripe?.defaultServerType }]);
  });
});

function stripeEntitlement(clerkUserId: string): BillingEntitlement {
  return {
    clerkUserId, source: 'stripe', planSlug: 'matrix_builder', status: 'active',
    maxRuntimeSlots: 1, includedRuntimeSlots: 1, addonRuntimeSlots: 0,
    defaultServerType: 'cpx32', allowedServerTypes: ['cpx32'],
    stripeSubscriptionId: 'sub_appstore', stripePriceId: 'price_builder_monthly',
    effectiveFrom: NOW.toISOString(), effectiveUntil: null, updatedAt: NOW.toISOString(),
  };
}
