import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MATRIX_APP_STORE_CREDIT_PRODUCTS,
  MATRIX_APP_STORE_PLAN_PRODUCTS,
  MatrixBillingStatusSchema,
  MatrixBillingStatusV2Schema,
  MatrixBillingStatusV3Schema,
  resolveMatrixAppStoreProduct,
} from '@matrix-os/contracts';
import { migrateAppStore } from '../../packages/platform/src/app-store/migration.js';
import { APP_STORE_SCHEMA_REVISION } from '../../packages/platform/src/app-store/migration-revision.js';
import { getRuntimeAccessDecision, type BillingEntitlement } from '../../packages/platform/src/billing.js';
import { resolveEffectiveBillingEntitlementForSlot } from '../../packages/platform/src/billing-entitlement-resolver.js';
import { createBillingRoutes, type StripeBillingClient } from '../../packages/platform/src/billing-routes.js';
import {
  enqueueBillingRuntimeAction,
  getBillingEntitlement,
  insertUserMachine,
  upsertBillingCustomer,
  upsertBillingEntitlement,
  upsertBillingSubscription,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

/**
 * The App Store entitlement source (spec 2796, plan layer E1). Faults detected:
 * a released app build that cannot parse an App Store subscriber's status (and
 * so locks them out), an App Store subscriber denied their computer because
 * slot resolution only reads Stripe, a Stripe write that silently replaces a
 * paid App Store plan (or the reverse, double billing), a runtime action with
 * no or two subscriptions, and an App Store product that grants the wrong item.
 */

const OWNER = 'user_appstore_owner';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const OTID = '2000000123456789';
const DAY = 24 * 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

const unusedStripe = new Proxy({ apiTimeoutMs: 10_000 }, {
  get(target, key) {
    if (key in target) return target[key as keyof typeof target];
    return () => { throw new Error('stripe must not be called'); };
  },
}) as unknown as StripeBillingClient;

function appStoreEntitlement(overrides: Partial<BillingEntitlement> = {}): BillingEntitlement {
  return {
    ...buildFreeEntitlement(OWNER, NOW),
    source: 'app_store',
    planSlug: 'matrix_builder',
    status: 'active',
    defaultServerType: 'cpx42',
    allowedServerTypes: ['cpx22', 'cpx42', 'cpx21', 'cpx31'],
    billingInterval: 'monthly',
    gracePeriodEndsAt: at(33 * DAY),
    effectiveFrom: at(-DAY),
    updatedAt: at(-DAY),
    appStoreOriginalTransactionId: OTID,
    ...overrides,
  };
}

function stripeEntitlement(overrides: Partial<BillingEntitlement> = {}): BillingEntitlement {
  return {
    ...buildFreeEntitlement(OWNER, NOW),
    source: 'stripe',
    planSlug: 'matrix_starter',
    status: 'active',
    defaultServerType: 'cpx22',
    allowedServerTypes: ['cpx22', 'cpx21'],
    stripeSubscriptionId: 'sub_owner',
    stripePriceId: 'price_starter_monthly',
    billingInterval: 'monthly',
    gracePeriodEndsAt: at(30 * DAY),
    effectiveFrom: at(-DAY),
    updatedAt: at(-DAY),
    ...overrides,
  };
}

describe('App Store billing source', () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  async function insertAppStoreSubscription(overrides: Record<string, unknown> = {}) {
    await db.executor.insertInto('app_store_subscriptions').values({
      original_transaction_id: OTID,
      clerk_user_id: OWNER,
      product_id: 'com.matrixos.mobile.plan.builder.monthly',
      plan_slug: 'matrix_builder',
      status: 'active',
      expires_at: at(30 * DAY),
      auto_renew: true,
      environment: 'Production',
      region_slug: 'region_fsn1',
      claimed_by: 'purchase',
      last_signed_at: at(-DAY),
      created_at: at(-DAY),
      updated_at: at(-DAY),
      ...overrides,
    }).execute();
  }

  async function status(
    path: string,
    options: {
      canPurchaseInApp?: boolean;
      /** The credit flag; 'fails' when its lookup throws, absent when it is not wired. */
      canPurchaseCreditInApp?: boolean | 'fails';
      env?: NodeJS.ProcessEnv;
      asked?: string[];
      creditAsked?: string[];
    } = {},
  ) {
    const credit = options.canPurchaseCreditInApp;
    const app = new Hono();
    app.route('/billing', createBillingRoutes({
      db,
      stripe: unusedStripe,
      env: options.env ?? {},
      resolveClerkUserId: async () => OWNER,
      now: () => NOW,
      ...(options.canPurchaseInApp === undefined ? {} : {
        appStore: {
          canPurchaseInApp: async (clerkUserId: string) => {
            options.asked?.push(clerkUserId);
            return options.canPurchaseInApp === true;
          },
          ...(credit === undefined ? {} : {
            canPurchaseCreditInApp: async (clerkUserId: string) => {
              options.creditAsked?.push(clerkUserId);
              if (credit === 'fails') throw new Error('flag service unreachable');
              return credit;
            },
          }),
        },
      }),
    }));
    const response = await app.request(path);
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  }

  describe('status for released app builds', () => {
    it('projects an App Store subscriber as a support-managed plan that the released schema accepts', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription();
      // The released iOS build sends the second path; web clients send the first.
      for (const path of ['/billing/status', '/billing/status?runtimeSlot=primary&trialOfferVersion=2']) {
        const response = await status(path, { canPurchaseInApp: true });
        expect(response.status).toBe(200);
        const parsed = MatrixBillingStatusSchema.safeParse(response.body);
        expect(parsed.success).toBe(true);
        expect(response.body).not.toHaveProperty('canPurchaseInApp');
        expect(response.body).not.toHaveProperty('appStoreOffer');
        expect(response.body.entitlement).not.toHaveProperty('appStore');
        expect(parsed.data?.entitlement).toMatchObject({ source: 'override', planSlug: 'matrix_builder', portalAvailable: false });
        expect(parsed.data?.access).toMatchObject({ runtimeProxyAllowed: true, reason: 'active' });
      }
    });

    it('keeps the released source enum: app_store exists only in v2', () => {
      expect(MatrixBillingStatusSchema.shape.entitlement.unwrap().shape.source.options)
        .toEqual(['stripe', 'override', 'free']);
    });
  });

  describe('status v2', () => {
    const V2 = '/billing/status?runtimeSlot=primary&trialOfferVersion=2&entitlementSourceVersion=2';

    it('reports the App Store source, its subscription and the plans the owner may run', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription({ auto_renew: false });
      const response = await status(V2);
      expect(response.status).toBe(200);
      const parsed = MatrixBillingStatusV2Schema.parse(response.body);
      expect(parsed.entitlement).toMatchObject({
        source: 'app_store',
        planSlug: 'matrix_builder',
        portalAvailable: false,
        allowedPlanSlugs: ['matrix_starter', 'matrix_builder'],
        appStore: {
          productId: 'com.matrixos.mobile.plan.builder.monthly',
          autoRenew: false,
          expiresAt: at(30 * DAY),
          inGracePeriod: false,
        },
      });
      expect(parsed.access).toMatchObject({ runtimeProxyAllowed: true, reason: 'active' });
      expect(parsed.canPurchaseInApp).toBe(false);
      expect(parsed.appStoreOffer).toBeNull();
    });

    it('describes the computer as it runs, which a plan change does not resize', async () => {
      // Built as Starter in Falkenstein, then the subscription moved to Builder.
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription();
      await insertUserMachine(db, {
        machineId: 'machine_appstore', clerkUserId: OWNER, handle: 'appstore-owner', runtimeSlot: 'primary',
        provisioningClass: 'customer', hetznerServerId: 99, publicIPv4: '203.0.113.20', status: 'running',
        imageVersion: 'v1', provisionedAt: at(-DAY), serverType: 'cpx22', location: 'fsn1',
      });
      const parsed = MatrixBillingStatusV2Schema.parse((await status(V2)).body);
      expect(parsed.entitlement?.appStore?.machine).toEqual({ vcpus: 2, memoryGb: 4, diskGb: 80 });
    });

    it('sizes the computer from the runtime catalog the offer comes from, so 7.1 and 7.2 agree', async () => {
      // The catalog sells Starter on a cpx22 with more disk than the built-in table says.
      const env = {
        MATRIX_RUNTIME_CATALOG_JSON: JSON.stringify({ profiles: [
          { sku: 'starter', label: 'Starter', provider: 'hetzner', serverType: 'cpx22', vcpu: 2, memoryGb: 4, diskGb: 160, regionSlug: null, active: true },
        ] }),
      };
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription();
      await insertUserMachine(db, {
        machineId: 'machine_appstore', clerkUserId: OWNER, handle: 'appstore-owner', runtimeSlot: 'primary',
        provisioningClass: 'customer', hetznerServerId: 99, publicIPv4: '203.0.113.20', status: 'running',
        imageVersion: 'v1', provisionedAt: at(-DAY), serverType: 'cpx22', location: 'fsn1',
      });
      const parsed = MatrixBillingStatusV2Schema.parse((await status(V2, { canPurchaseInApp: true, env })).body);
      const offered = parsed.appStoreOffer?.plans[0]?.machines.find((machine) => machine.regionSlug === 'region_fsn1');
      expect(parsed.entitlement?.appStore?.machine).toEqual({ vcpus: 2, memoryGb: 4, diskGb: 160 });
      expect(offered).toEqual({ regionSlug: 'region_fsn1', vcpus: 2, memoryGb: 4, diskGb: 160 });
    });

    it('names no computer before one is built, or for a server type outside the catalog', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription();
      expect(MatrixBillingStatusV2Schema.parse((await status(V2)).body).entitlement?.appStore?.machine).toBeNull();
      await insertUserMachine(db, {
        machineId: 'machine_appstore', clerkUserId: OWNER, handle: 'appstore-owner', runtimeSlot: 'primary',
        provisioningClass: 'customer', hetznerServerId: 99, publicIPv4: '203.0.113.20', status: 'running',
        imageVersion: 'v1', provisionedAt: at(-DAY), serverType: 'cx22',
      });
      expect(MatrixBillingStatusV2Schema.parse((await status(V2)).body).entitlement?.appStore?.machine).toBeNull();
    });

    it('offers no Stripe portal to an App Store subscriber who once had a Stripe customer', async () => {
      await upsertBillingCustomer(db, { clerkUserId: OWNER, stripeCustomerId: 'cus_former', createdAt: at(-9 * DAY), updatedAt: at(-9 * DAY) });
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription();
      const v2 = MatrixBillingStatusV2Schema.parse((await status(V2)).body);
      const legacy = MatrixBillingStatusSchema.parse((await status('/billing/status?runtimeSlot=primary')).body);
      expect(v2.entitlement).toMatchObject({ source: 'app_store', portalAvailable: false });
      expect(legacy.entitlement).toMatchObject({ source: 'override', portalAvailable: false });
    });

    it('shows the grace period while Apple retries a failed renewal', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement({ status: 'past_due', gracePeriodEndsAt: at(2 * DAY) }));
      await insertAppStoreSubscription({ status: 'grace_period', expires_at: at(-DAY) });
      const parsed = MatrixBillingStatusV2Schema.parse((await status(V2)).body);
      expect(parsed.access).toMatchObject({ runtimeProxyAllowed: true, reason: 'grace_period' });
      expect(parsed.entitlement?.appStore?.inGracePeriod).toBe(true);
    });

    it('keeps an ended App Store plan visible as ended instead of no plan', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement({ status: 'ended', gracePeriodEndsAt: at(-DAY) }));
      await insertAppStoreSubscription({ status: 'expired', expires_at: at(-4 * DAY), auto_renew: false });
      const parsed = MatrixBillingStatusV2Schema.parse((await status(V2)).body);
      expect(parsed.entitlement).toMatchObject({ source: 'app_store', status: 'ended' });
      expect(parsed.access).toMatchObject({ runtimeProxyAllowed: false, reason: 'payment_required' });
    });

    it('lists the plans and sizes for sale from the server catalog, asked per owner', async () => {
      const asked: string[] = [];
      const response = await status(V2, { canPurchaseInApp: true, asked });
      const parsed = MatrixBillingStatusV2Schema.parse(response.body);
      expect(asked).toEqual([OWNER]);
      expect(parsed.canPurchaseInApp).toBe(true);
      expect(parsed.appStoreOffer?.plans.map((plan) => [plan.planSlug, plan.productId])).toEqual([
        ['matrix_starter', 'com.matrixos.mobile.plan.starter.monthly'],
        ['matrix_builder', 'com.matrixos.mobile.plan.builder.monthly'],
        ['matrix_max', 'com.matrixos.mobile.plan.max.monthly'],
      ]);
      expect(parsed.appStoreOffer?.plans[0]?.machines).toContainEqual({
        regionSlug: 'region_fsn1', vcpus: 2, memoryGb: 4, diskGb: 80,
      });
      expect(parsed.appStoreOffer?.plans[0]?.machines).toHaveLength(5);
      // No paid plan yet: credit is not for sale.
      expect(parsed.appStoreOffer?.creditPacks).toEqual([]);
    });

    it('stops offering a plan the server catalog no longer sells, with no app change', async () => {
      const env = {
        MATRIX_RUNTIME_CATALOG_JSON: JSON.stringify({ profiles: [
          { sku: 'starter', label: 'Starter', provider: 'hetzner', serverType: 'cpx22', vcpu: 2, memoryGb: 4, diskGb: 80, regionSlug: null, active: true },
          { sku: 'builder', label: 'Builder', provider: 'hetzner', serverType: 'cpx42', vcpu: 8, memoryGb: 16, diskGb: 320, regionSlug: 'region_nbg1', active: true },
          { sku: 'builder', label: 'Builder', provider: 'hetzner', serverType: 'metal', vcpu: 8, memoryGb: 32, diskGb: 240, regionSlug: 'region_fsn1', active: true },
          { sku: 'max', label: 'Max', provider: 'hetzner', serverType: 'cpx52', vcpu: 12, memoryGb: 24, diskGb: 480, regionSlug: null, active: false },
        ] }),
      };
      const parsed = MatrixBillingStatusV2Schema.parse((await status(V2, { canPurchaseInApp: true, env })).body);
      expect(parsed.appStoreOffer?.plans).toEqual([
        {
          planSlug: 'matrix_starter',
          productId: 'com.matrixos.mobile.plan.starter.monthly',
          machines: ['region_fsn1', 'region_nbg1', 'region_hel1', 'region_ash', 'region_hil']
            .map((regionSlug) => ({ regionSlug, vcpus: 2, memoryGb: 4, diskGb: 80 })),
        },
        {
          planSlug: 'matrix_builder',
          productId: 'com.matrixos.mobile.plan.builder.monthly',
          // Falkenstein Builder is a bare-metal waitlist shape, which Apple cannot sell.
          machines: [{ regionSlug: 'region_nbg1', vcpus: 8, memoryGb: 16, diskGb: 320 }],
        },
      ]);
    });

    it('sells credit packs only to an owner whose paid plan grants access, while credit sales are on', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription();
      const creditAsked: string[] = [];
      const paid = MatrixBillingStatusV2Schema.parse((await status(V2, {
        canPurchaseInApp: true, canPurchaseCreditInApp: true, creditAsked,
      })).body);
      expect(creditAsked).toEqual([OWNER]);
      expect(paid.appStoreOffer?.creditPacks).toEqual(
        MATRIX_APP_STORE_CREDIT_PRODUCTS.map(({ pack, productId }) => ({ pack, productId })),
      );
      const off = MatrixBillingStatusV2Schema.parse((await status(V2, { canPurchaseInApp: false, canPurchaseCreditInApp: true })).body);
      expect(off.canPurchaseInApp).toBe(false);
      expect(off.appStoreOffer).toBeNull();
    });

    it('keeps selling plans without credit packs while credit sales are off or not wired', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription();
      for (const credit of [false, undefined]) {
        const parsed = MatrixBillingStatusV2Schema.parse((await status(V2, { canPurchaseInApp: true, canPurchaseCreditInApp: credit })).body);
        expect(parsed.canPurchaseInApp).toBe(true);
        expect(parsed.appStoreOffer?.plans).toHaveLength(3);
        expect(parsed.appStoreOffer?.creditPacks).toEqual([]);
      }
    });

    it('still answers, with plans for sale and credit off, when the credit flag lookup fails', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription();
      const response = await status(V2, { canPurchaseInApp: true, canPurchaseCreditInApp: 'fails' });
      expect(response.status).toBe(200);
      const parsed = MatrixBillingStatusV2Schema.parse(response.body);
      expect(parsed).toMatchObject({ canPurchaseInApp: true, entitlement: { source: 'app_store' } });
      expect(parsed.appStoreOffer?.plans).toHaveLength(3);
      expect(parsed.appStoreOffer?.creditPacks).toEqual([]);
    });

    it('still answers when the purchase flag lookup fails, with in-app purchases off', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription();
      const app = new Hono();
      app.route('/billing', createBillingRoutes({
        db, stripe: unusedStripe, env: {}, resolveClerkUserId: async () => OWNER, now: () => NOW,
        appStore: { canPurchaseInApp: async () => { throw new Error('flag service unreachable'); } },
      }));
      const response = await app.request(V2);
      expect(response.status).toBe(200);
      const parsed = MatrixBillingStatusV2Schema.parse(await response.json());
      expect(parsed).toMatchObject({ canPurchaseInApp: false, appStoreOffer: null, entitlement: { source: 'app_store' } });
    });

    it('drops a catalog profile the offer cannot carry instead of failing every status', async () => {
      const profile = (sku: string, sizes: { vcpu: number; memoryGb: number; diskGb: number }) => ({
        sku, label: sku, provider: 'hetzner', serverType: `cpx-${sku}`, regionSlug: null, active: true, ...sizes,
      });
      const env = {
        MATRIX_RUNTIME_CATALOG_JSON: JSON.stringify({ profiles: [
          profile('starter', { vcpu: 2, memoryGb: 4, diskGb: 80 }),
          profile('builder', { vcpu: 8.5, memoryGb: 16, diskGb: 320 }),
          profile('max', { vcpu: 12, memoryGb: 8192, diskGb: 480 }),
        ] }),
      };
      const response = await status(V2, { canPurchaseInApp: true, env });
      expect(response.status).toBe(200);
      expect(MatrixBillingStatusV2Schema.parse(response.body).appStoreOffer?.plans.map((plan) => plan.planSlug))
        .toEqual(['matrix_starter']);
      const disk = { MATRIX_RUNTIME_CATALOG_JSON: JSON.stringify({ profiles: [profile('starter', { vcpu: 2, memoryGb: 4, diskGb: 200_000 })] }) };
      const diskResponse = await status(V2, { canPurchaseInApp: true, env: disk });
      expect(diskResponse.status).toBe(200);
      expect(MatrixBillingStatusV2Schema.parse(diskResponse.body).appStoreOffer?.plans).toEqual([]);
    });

    it('leaves Stripe subscribers unchanged apart from the new fields', async () => {
      await upsertBillingEntitlement(db, stripeEntitlement());
      const legacy = MatrixBillingStatusSchema.parse((await status('/billing/status')).body);
      const v2 = MatrixBillingStatusV2Schema.parse((await status('/billing/status?entitlementSourceVersion=2')).body);
      expect(legacy.entitlement?.source).toBe('stripe');
      expect(v2.entitlement).toMatchObject({ source: 'stripe', appStore: null });
      expect({ ...v2.entitlement, appStore: undefined }).toEqual({ ...legacy.entitlement, appStore: undefined });
    });

    it('refuses an unknown status version', async () => {
      expect((await status('/billing/status?entitlementSourceVersion=4')).status).toBe(400);
    });
  });

  describe('status v3', () => {
    const V2 = '/billing/status?runtimeSlot=primary&trialOfferVersion=2&entitlementSourceVersion=2';
    const V3 = '/billing/status?runtimeSlot=primary&trialOfferVersion=2&entitlementSourceVersion=3';
    const MOVES_TO_STARTER = { renewal_product_id: 'com.matrixos.mobile.plan.starter.monthly' };

    it('names the plan the next renewal moves to, beside the plan that runs until then', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription(MOVES_TO_STARTER);
      const parsed = MatrixBillingStatusV3Schema.parse((await status(V3)).body);
      expect(parsed.entitlement).toMatchObject({
        source: 'app_store',
        planSlug: 'matrix_builder',
        appStore: { productId: 'com.matrixos.mobile.plan.builder.monthly', autoRenew: true, renewalPlanSlug: 'matrix_starter' },
      });
    });

    it.each([
      ['the plan renews as it is', {}],
      ['Apple names the plan the owner already has', { renewal_product_id: 'com.matrixos.mobile.plan.builder.monthly' }],
      ['renewal is off', { ...MOVES_TO_STARTER, auto_renew: false }],
      ['the subscription expired', { ...MOVES_TO_STARTER, status: 'expired' }],
      ['the subscription was refunded', { ...MOVES_TO_STARTER, status: 'revoked' }],
      ['the product is not one Matrix sells', { renewal_product_id: 'com.matrixos.mobile.plan.retired.monthly' }],
    ])('names no next plan when %s', async (_reason, subscription) => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription(subscription);
      const parsed = MatrixBillingStatusV3Schema.parse((await status(V3)).body);
      expect(parsed.entitlement?.appStore).toMatchObject({ renewalPlanSlug: null });
    });

    it('keeps the next plan out of version 2, which installed apps parse strictly', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await insertAppStoreSubscription(MOVES_TO_STARTER);
      const { body } = await status(V2);
      expect(MatrixBillingStatusV2Schema.safeParse(body).success).toBe(true);
      expect(JSON.stringify(body)).not.toContain('renewalPlanSlug');
    });

    it('answers an owner Apple does not bill as version 2 does', async () => {
      await upsertBillingCustomer(db, { clerkUserId: OWNER, stripeCustomerId: 'cus_owner', createdAt: at(-DAY), updatedAt: at(-DAY) });
      await upsertBillingSubscription(db, {
        clerkUserId: OWNER, stripeCustomerId: 'cus_owner', stripeSubscriptionId: 'sub_owner', runtimeSlot: 'primary', planSlug: 'matrix_starter',
        stripePriceId: 'price_starter_monthly', billingInterval: 'monthly', status: 'active', currentPeriodEnd: at(30 * DAY),
        gracePeriodEndsAt: null, latestEventCreatedAt: at(-DAY), latestEventId: 'evt_owner', updatedAt: at(-DAY),
      });
      await upsertBillingEntitlement(db, stripeEntitlement());
      const v3 = await status(V3);
      expect(MatrixBillingStatusV3Schema.parse(v3.body).entitlement).toMatchObject({ source: 'stripe', appStore: null });
      expect(v3.body).toEqual((await status(V2)).body);
    });
  });

  describe('runtime access', () => {
    it('lets an App Store subscriber reach their primary computer and nothing else', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      const primary = await resolveEffectiveBillingEntitlementForSlot(db, OWNER, NOW, 'primary', {});
      expect(primary).toMatchObject({ source: 'app_store', planSlug: 'matrix_builder', appStoreOriginalTransactionId: OTID });
      expect(getRuntimeAccessDecision(primary, NOW).runtimeProxyAllowed).toBe(true);
      expect(await resolveEffectiveBillingEntitlementForSlot(db, OWNER, NOW, 'secondary', {})).toBeNull();
    });
  });

  describe('paid source guard', () => {
    it('never lets a Stripe update replace a live App Store plan', async () => {
      for (const appStoreStatus of ['active', 'past_due'] as const) {
        await upsertBillingEntitlement(db, appStoreEntitlement({ status: appStoreStatus }));
        await upsertBillingEntitlement(db, stripeEntitlement({ updatedAt: at(0) }));
        await upsertBillingEntitlement(db, stripeEntitlement({ status: 'canceled', gracePeriodEndsAt: at(-DAY), updatedAt: at(1000) }));
        expect(await getBillingEntitlement(db, OWNER)).toMatchObject({
          source: 'app_store', status: appStoreStatus, appStoreOriginalTransactionId: OTID,
        });
        await db.executor.deleteFrom('billing_entitlements').where('clerk_user_id', '=', OWNER).execute();
      }
    });

    it('lets a live Stripe subscription follow an App Store plan that has ended', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement({ status: 'ended', gracePeriodEndsAt: at(-DAY) }));
      // An ended Stripe subscription changes nothing; a live one takes over.
      await upsertBillingEntitlement(db, stripeEntitlement({ status: 'canceled', gracePeriodEndsAt: at(-DAY), updatedAt: at(0) }));
      expect((await getBillingEntitlement(db, OWNER))?.source).toBe('app_store');
      await upsertBillingEntitlement(db, stripeEntitlement({ updatedAt: at(1000) }));
      const stored = await getBillingEntitlement(db, OWNER);
      expect(stored).toMatchObject({ source: 'stripe', stripeSubscriptionId: 'sub_owner' });
      expect(stored).not.toHaveProperty('appStoreOriginalTransactionId');
    });

    it('never lets a plain App Store write replace a live Stripe plan', async () => {
      for (const stripeStatus of ['active', 'trialing', 'past_due'] as const) {
        await upsertBillingEntitlement(db, stripeEntitlement({ status: stripeStatus }));
        await upsertBillingEntitlement(db, appStoreEntitlement({ updatedAt: at(0) }));
        expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'stripe', status: stripeStatus });
        await db.executor.deleteFrom('billing_entitlements').where('clerk_user_id', '=', OWNER).execute();
      }
    });

    it('lets an App Store purchase follow a canceled Stripe plan or a free plan', async () => {
      await upsertBillingEntitlement(db, stripeEntitlement({ status: 'canceled', gracePeriodEndsAt: at(2 * DAY) }));
      await upsertBillingEntitlement(db, appStoreEntitlement({ updatedAt: at(0) }));
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', appStoreOriginalTransactionId: OTID });

      await db.executor.deleteFrom('billing_entitlements').where('clerk_user_id', '=', OWNER).execute();
      await upsertBillingEntitlement(db, buildFreeEntitlement(OWNER, new Date(at(-DAY))));
      await upsertBillingEntitlement(db, appStoreEntitlement({ updatedAt: at(0) }));
      expect((await getBillingEntitlement(db, OWNER))?.source).toBe('app_store');
    });

    it('applies renewals of the same App Store subscription but not a second one over a live plan', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await upsertBillingEntitlement(db, appStoreEntitlement({
        appStoreOriginalTransactionId: '2000000999999999', planSlug: 'matrix_max', updatedAt: at(0),
      }));
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ planSlug: 'matrix_builder', appStoreOriginalTransactionId: OTID });
      await upsertBillingEntitlement(db, appStoreEntitlement({ planSlug: 'matrix_max', gracePeriodEndsAt: at(63 * DAY), updatedAt: at(1000) }));
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ planSlug: 'matrix_max', gracePeriodEndsAt: at(63 * DAY) });
    });

    it('never lets an ended App Store record replace a free plan, only end its own subscription', async () => {
      await upsertBillingEntitlement(db, buildFreeEntitlement(OWNER, new Date(at(-DAY))));
      // A late EXPIRED, REFUND or billing-retry update for an old subscription.
      for (const ended of [
        { status: 'canceled', gracePeriodEndsAt: at(-DAY) },
        { status: 'past_due', gracePeriodEndsAt: null },
      ] as const) {
        await upsertBillingEntitlement(db, appStoreEntitlement({ ...ended, updatedAt: at(0) }));
        expect((await getBillingEntitlement(db, OWNER))?.source).toBe('free');
      }
      await db.executor.deleteFrom('billing_entitlements').where('clerk_user_id', '=', OWNER).execute();
      await upsertBillingEntitlement(db, appStoreEntitlement({ status: 'canceled', gracePeriodEndsAt: at(-DAY) }));
      await upsertBillingEntitlement(db, appStoreEntitlement({
        appStoreOriginalTransactionId: '2000000999999999', status: 'canceled', gracePeriodEndsAt: at(-2 * DAY), updatedAt: at(0),
      }));
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ appStoreOriginalTransactionId: OTID });
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await upsertBillingEntitlement(db, appStoreEntitlement({ status: 'canceled', gracePeriodEndsAt: at(-DAY), updatedAt: at(1000) }));
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ status: 'canceled', appStoreOriginalTransactionId: OTID });
    });

    it('never lets a free plan replace a live App Store plan', async () => {
      for (const live of [{ status: 'active' }, { status: 'past_due', gracePeriodEndsAt: at(DAY) }] as const) {
        await upsertBillingEntitlement(db, appStoreEntitlement(live));
        await upsertBillingEntitlement(db, buildFreeEntitlement(OWNER, new Date(at(1000))));
        expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', status: live.status });
        await db.executor.deleteFrom('billing_entitlements').where('clerk_user_id', '=', OWNER).execute();
      }
      // Once the App Store plan has ended, the free plan may follow it.
      await upsertBillingEntitlement(db, appStoreEntitlement({ status: 'canceled', gracePeriodEndsAt: at(-DAY) }));
      await upsertBillingEntitlement(db, buildFreeEntitlement(OWNER, new Date(at(1000))));
      expect((await getBillingEntitlement(db, OWNER))?.source).toBe('free');
    });

    it('lets an App Store plan replace a row from another slot\'s Stripe plan, never the primary slot\'s', async () => {
      await upsertBillingCustomer(db, { clerkUserId: OWNER, stripeCustomerId: 'cus_owner', createdAt: at(-2 * DAY), updatedAt: at(-2 * DAY) });
      const subscription = (id: string, runtimeSlot: string, status: 'active' | 'canceled', updatedAt: string) =>
        upsertBillingSubscription(db, {
          clerkUserId: OWNER, stripeCustomerId: 'cus_owner', stripeSubscriptionId: id, runtimeSlot, planSlug: 'matrix_starter',
          stripePriceId: 'price_starter_monthly', billingInterval: 'monthly', status, currentPeriodEnd: at(30 * DAY),
          gracePeriodEndsAt: null, latestEventCreatedAt: updatedAt, latestEventId: `evt_${id}_${status}`, updatedAt,
        });
      await subscription('sub_primary', 'primary', 'active', at(-DAY));
      await subscription('sub_tools', 'tools', 'active', at(-DAY));
      await upsertBillingEntitlement(db, stripeEntitlement({ stripeSubscriptionId: 'sub_tools' }));
      // The primary slot is still billed by Stripe: no double billing.
      await upsertBillingEntitlement(db, appStoreEntitlement({ updatedAt: at(0) }));
      expect((await getBillingEntitlement(db, OWNER))?.source).toBe('stripe');

      await subscription('sub_primary', 'primary', 'canceled', at(500));
      await upsertBillingEntitlement(db, appStoreEntitlement({ updatedAt: at(1000) }));
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', appStoreOriginalTransactionId: OTID });
      // That slot's renewals never undo it, and its computer keeps its own Stripe plan.
      await upsertBillingEntitlement(db, stripeEntitlement({ stripeSubscriptionId: 'sub_tools', updatedAt: at(2000) }));
      expect((await getBillingEntitlement(db, OWNER))?.source).toBe('app_store');
    });

    it('never lets one App Store subscription back two owners', async () => {
      await upsertBillingEntitlement(db, appStoreEntitlement());
      await expect(upsertBillingEntitlement(db, appStoreEntitlement({ clerkUserId: 'user_appstore_second' }))).rejects.toThrow();
      expect(await getBillingEntitlement(db, 'user_appstore_second')).toBeUndefined();
    });

    it('refuses an App Store entitlement row without its subscription', async () => {
      await expect(upsertBillingEntitlement(db, appStoreEntitlement({ appStoreOriginalTransactionId: null })))
        .rejects.toThrow();
      expect(await getBillingEntitlement(db, OWNER)).toBeUndefined();
    });
  });

  describe('billing runtime actions', () => {
    it('accepts exactly one subscription reference', async () => {
      await insertUserMachine(db, {
        machineId: 'machine_appstore', clerkUserId: OWNER, handle: 'appstore-owner', runtimeSlot: 'primary',
        provisioningClass: 'customer', hetznerServerId: 99, publicIPv4: '203.0.113.20', status: 'running',
        imageVersion: 'v1', provisionedAt: at(-DAY),
      });
      const row = (id: string, refs: { stripe_subscription_id: string | null; app_store_original_transaction_id: string | null }) =>
        db.executor.insertInto('billing_runtime_actions').values({
          id, machine_id: 'machine_appstore', action: 'suspend', reason: 'app_store_expired', status: 'completed',
          execute_after: at(0), attempts: 0, created_at: at(0), updated_at: at(0), ...refs,
        }).execute();
      await expect(row('stripe', { stripe_subscription_id: 'sub_owner', app_store_original_transaction_id: null })).resolves.toBeDefined();
      await expect(row('apple', { stripe_subscription_id: null, app_store_original_transaction_id: OTID })).resolves.toBeDefined();
      await expect(row('both', { stripe_subscription_id: 'sub_owner', app_store_original_transaction_id: OTID })).rejects.toThrow();
      await expect(row('neither', { stripe_subscription_id: null, app_store_original_transaction_id: null })).rejects.toThrow();
      const ids = await db.executor.selectFrom('billing_runtime_actions').select('id').where('machine_id', '=', 'machine_appstore').execute();
      expect(ids.map(({ id }) => id).sort()).toEqual(['apple', 'stripe']);
    });

    it('lets a Stripe action take over a queued App Store action, keeping one reference', async () => {
      await insertUserMachine(db, {
        machineId: 'machine_appstore', clerkUserId: OWNER, handle: 'appstore-owner', runtimeSlot: 'primary',
        provisioningClass: 'customer', hetznerServerId: 99, publicIPv4: '203.0.113.20', status: 'running',
        imageVersion: 'v1', provisionedAt: at(-DAY),
      });
      await db.executor.insertInto('billing_runtime_actions').values({
        id: 'apple', machine_id: 'machine_appstore', action: 'suspend', reason: 'app_store_expired', status: 'queued',
        execute_after: at(DAY), attempts: 0, created_at: at(0), updated_at: at(0),
        stripe_subscription_id: null, app_store_original_transaction_id: OTID,
      }).execute();
      await expect(enqueueBillingRuntimeAction(db, {
        clerkUserId: OWNER, runtimeSlot: 'primary', stripeSubscriptionId: 'sub_owner', action: 'suspend',
        reason: 'trial_ended_unpaid', executeAfter: at(2 * DAY), createdAt: at(1000),
      })).resolves.toMatchObject({ stripeSubscriptionId: 'sub_owner' });
      expect(await db.executor.selectFrom('billing_runtime_actions')
        .select(['stripe_subscription_id', 'app_store_original_transaction_id']).execute())
        .toEqual([{ stripe_subscription_id: 'sub_owner', app_store_original_transaction_id: null }]);
    });
  });

  describe('schema', () => {
    it('binds the App Store migration to its own revision and re-runs cleanly', async () => {
      const source = await readFile('packages/platform/src/app-store/migration.ts');
      expect(APP_STORE_SCHEMA_REVISION.fingerprint).toBe(createHash('sha256').update(source).digest('hex'));
      await db.kysely.transaction().execute((trx) => migrateAppStore(trx));
      const tables = await db.executor.selectFrom('information_schema.tables' as never)
        .select('table_name' as never).where('table_name' as never, 'like', 'app_store_%' as never).execute();
      expect((tables as Array<{ table_name: string }>).map((table) => table.table_name).sort()).toEqual([
        'app_store_accounts', 'app_store_job_runs', 'app_store_machines', 'app_store_notifications', 'app_store_purchase_intents',
        'app_store_request_windows', 'app_store_stripe_conflicts', 'app_store_subscriptions', 'app_store_transactions',
      ]);
    });
  });
});

describe('App Store product catalog', () => {
  it('maps every product to exactly the plan or credit pack it sells, and nothing else resolves', () => {
    expect(MATRIX_APP_STORE_PLAN_PRODUCTS.map((product) => resolveMatrixAppStoreProduct(product.productId))).toEqual([
      { kind: 'plan', productId: 'com.matrixos.mobile.plan.max.monthly', planSlug: 'matrix_max', groupLevel: 1 },
      { kind: 'plan', productId: 'com.matrixos.mobile.plan.builder.monthly', planSlug: 'matrix_builder', groupLevel: 2 },
      { kind: 'plan', productId: 'com.matrixos.mobile.plan.starter.monthly', planSlug: 'matrix_starter', groupLevel: 3 },
    ]);
    expect(MATRIX_APP_STORE_CREDIT_PRODUCTS.map((product) => resolveMatrixAppStoreProduct(product.productId))).toEqual([
      { kind: 'credit', productId: 'com.matrixos.mobile.credit.usd5', pack: 'usd_5', amountUsd: 5 },
      { kind: 'credit', productId: 'com.matrixos.mobile.credit.usd10', pack: 'usd_10', amountUsd: 10 },
      { kind: 'credit', productId: 'com.matrixos.mobile.credit.usd25', pack: 'usd_25', amountUsd: 25 },
    ]);
    for (const productId of [
      'com.matrixos.mobile.plan.max.yearly',
      'com.matrixos.mobile.plan.max.monthly ',
      'COM.MATRIXOS.MOBILE.PLAN.MAX.MONTHLY',
      'com.matrixos.mobile.credit.usd100',
      'com.other.app.plan.max.monthly',
      '',
    ]) {
      expect(resolveMatrixAppStoreProduct(productId)).toBeUndefined();
    }
  });
});
