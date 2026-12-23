import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  MATRIX_APP_STORE_RUNTIME_SLOT,
  MatrixAppStoreIntentRequestSchema,
  MatrixAppStoreReleaseRequestSchema,
  matrixAppStoreCreditProductId,
  type MatrixAppStoreIntent,
} from '@matrix-os/contracts';
import { getRuntimeAccessDecision, loadRuntimeCatalog } from '../billing.js';
import { isAiCreditCheckoutRouteHealthy } from '../ai-credit-checkout-readiness.js';
import { resolveEffectiveBillingEntitlementForSlot } from '../billing-entitlement-resolver.js';
import { getActiveUserMachineByClerkId } from '../db.js';
import { APP_STORE_INTENT_LIFETIME_MS, releaseAppStorePlanIntent, reserveAppStorePlanIntent } from './intent-reservation.js';
import { appStorePlansForSale } from './plans-for-sale.js';
import { appStoreFailure, appStoreRefusal, readAppStoreRequest, type AppStoreRouteContext } from './route-helpers.js';
import { admitAppStoreRequest, ensureAppStoreAccountToken } from './store.js';

export const APP_STORE_INTENTS_PER_HOUR = 10;
/** Releases follow cancelled or failed purchases, so they get more room than new intents. */
export const APP_STORE_RELEASES_PER_HOUR = 30;

/**
 * `POST /billing/app-store/intents`: the checks web checkout makes, before
 * Apple is asked to charge. Returns the product and the owner's
 * appAccountToken, which every in-app purchase carries back to us.
 */
export function registerAppStoreIntentRoute(app: Hono, ctx: AppStoreRouteContext): void {
  app.post('/intents', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    const request = await readAppStoreRequest(ctx, c, MatrixAppStoreIntentRequestSchema);
    if (request instanceof Response) return request;
    const { owner, body } = request;
    const now = ctx.now();
    try {
      if (!await admitAppStoreRequest(ctx.db, {
        clerkUserId: owner, route: 'intents', limitPerHour: APP_STORE_INTENTS_PER_HOUR, now,
      })) return appStoreRefusal(c, 'rate_limited');
      // The rollout flag stops new purchases only; everything already bought keeps working.
      if (!await ctx.canPurchaseInApp(owner)) return appStoreRefusal(c, 'unavailable');

      if (body.kind === 'plan') {
        // Read before the owner locks: the catalog is configuration, not owner state.
        const plan = appStorePlansForSale(loadRuntimeCatalog(ctx.env)).find((offer) => offer.planSlug === body.planSlug);
        if (!plan?.machines.some((machine) => machine.regionSlug === body.regionSlug)) {
          return appStoreRefusal(c, 'capacity_unavailable');
        }
        const appAccountToken = await ensureAppStoreAccountToken(ctx.db, owner, now);
        const reserved = await reserveAppStorePlanIntent(ctx.db, { clerkUserId: owner, request: body, productId: plan.productId, now });
        if ('refusal' in reserved) return appStoreRefusal(c, reserved.refusal);
        return c.json({ intentId: reserved.intentId, productId: plan.productId, appAccountToken } satisfies MatrixAppStoreIntent, 201);
      }

      // Credit sales have their own flag; turning it off stops new packs only.
      if (!await ctx.canPurchaseCreditInApp(owner)) return appStoreRefusal(c, 'unavailable');
      // Credit is sold only to owners with live paid access from any source, and
      // only when web checkout would sell it: a running, authorized computer
      // whose Matrix AI funding is healthy. Apple charges before we can credit.
      const entitlement = await resolveEffectiveBillingEntitlementForSlot(ctx.db, owner, now, MATRIX_APP_STORE_RUNTIME_SLOT, ctx.env);
      if (!entitlement || entitlement.source === 'free' || !getRuntimeAccessDecision(entitlement, now).runtimeProxyAllowed) {
        return appStoreRefusal(c, 'unavailable');
      }
      const machine = await getActiveUserMachineByClerkId(ctx.db, owner, MATRIX_APP_STORE_RUNTIME_SLOT);
      if (!ctx.credit || !machine || machine.status !== 'running' || machine.activationState !== 'authorized'
        || !await isAiCreditCheckoutRouteHealthy({
          repository: ctx.credit,
          identity: { ownerId: owner, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot },
          ...(ctx.fundedModelProbes ? { modelProbes: ctx.fundedModelProbes } : {}),
          now: ctx.now,
          signal: c.req.raw.signal,
        })) {
        return appStoreRefusal(c, 'unavailable');
      }
      const productId = matrixAppStoreCreditProductId(body.pack);
      const appAccountToken = await ensureAppStoreAccountToken(ctx.db, owner, now);
      const intentId = randomUUID();
      // A credit pack is a consumable: several may be outstanding, and each is credited once.
      await ctx.db.executor.insertInto('app_store_purchase_intents').values({
        intent_id: intentId,
        clerk_user_id: owner,
        kind: 'credit',
        product_id: productId,
        plan_slug: null,
        region_slug: null,
        credit_pack: body.pack,
        created_at: now,
        expires_at: new Date(now.getTime() + APP_STORE_INTENT_LIFETIME_MS),
      }).execute();
      return c.json({ intentId, productId, appAccountToken } satisfies MatrixAppStoreIntent, 201);
    } catch (err: unknown) {
      return appStoreFailure(c, 'intents', err);
    }
  });

  /**
   * `POST /billing/app-store/intents/release`: the app saw StoreKit end a plan
   * purchase without a charge (cancelled, failed before payment, or a downgrade
   * Apple schedules), so the owner's place is free for another device or the
   * free plan. A purchase that is pending or unanswered is never released.
   * When the intent replaced one whose purchase can still arrive, that one
   * holds the place again and the answer names it.
   */
  app.post('/intents/release', bodyLimit({ maxSize: 1024 }), async (c) => {
    const request = await readAppStoreRequest(ctx, c, MatrixAppStoreReleaseRequestSchema);
    if (request instanceof Response) return request;
    const { owner, body } = request;
    try {
      if (!await admitAppStoreRequest(ctx.db, {
        clerkUserId: owner, route: 'release', limitPerHour: APP_STORE_RELEASES_PER_HOUR, now: ctx.now(),
      })) return appStoreRefusal(c, 'rate_limited');
      const answer = await releaseAppStorePlanIntent(ctx.db, { clerkUserId: owner, intentId: body.intentId, now: ctx.now() });
      return c.json(answer, 200);
    } catch (err: unknown) {
      return appStoreFailure(c, 'release', err);
    }
  });
}
