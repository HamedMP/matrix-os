import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  MATRIX_APP_STORE_RUNTIME_SLOT,
  MATRIX_HOSTED_BILLING_PLAN_SLUGS,
  MATRIX_HOSTED_BILLING_REGION_SLUGS,
  MatrixAppStoreCreditPackSchema,
  matrixAppStoreCreditProductId,
} from '@matrix-os/contracts';
import { z } from 'zod/v4';
import { getRuntimeAccessDecision, loadRuntimeCatalog } from '../billing.js';
import { isAiCreditCheckoutRouteHealthy } from '../ai-credit-checkout-readiness.js';
import { resolveEffectiveBillingEntitlementForSlot } from '../billing-entitlement-resolver.js';
import { getActiveUserMachineByClerkId } from '../db.js';
import { ownerOnFreePlan } from '../free-tier/free-checkout-guard.js';
import { liveAppStorePlan, stripeBillsOwner } from './double-billing.js';
import { appStorePlansForSale } from './plans-for-sale.js';
import { appStoreFailure, appStoreRefusal, readAppStoreRequest, type AppStoreRouteContext } from './route-helpers.js';
import { admitAppStoreRequest, ensureAppStoreAccountToken, findAppStorePurchaseLink } from './store.js';

export const APP_STORE_INTENTS_PER_HOUR = 10;
const INTENT_LIFETIME_MS = 24 * 60 * 60 * 1000;

const IntentRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('plan'),
    planSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
    regionSlug: z.enum(MATRIX_HOSTED_BILLING_REGION_SLUGS),
    /** A plan change: the subscription StoreKit holds on this device, which Apple changes in place. */
    originalTransactionId: z.string().regex(/^[0-9]{1,32}$/).optional(),
  }),
  z.strictObject({ kind: z.literal('credit'), pack: MatrixAppStoreCreditPackSchema }),
]);

/**
 * `POST /billing/app-store/intents`: the checks web checkout makes, before
 * Apple is asked to charge. Returns the product and the owner's
 * appAccountToken, which every in-app purchase carries back to us.
 */
export function registerAppStoreIntentRoute(app: Hono, ctx: AppStoreRouteContext): void {
  app.post('/intents', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    const request = await readAppStoreRequest(ctx, c, IntentRequestSchema);
    if (request instanceof Response) return request;
    const { owner, body } = request;
    const now = ctx.now();
    try {
      if (!await admitAppStoreRequest(ctx.db, {
        clerkUserId: owner, route: 'intents', limitPerHour: APP_STORE_INTENTS_PER_HOUR, now,
      })) return appStoreRefusal(c, 'rate_limited');
      // The rollout flag stops new purchases only; everything already bought keeps working.
      if (!await ctx.canPurchaseInApp(owner)) return appStoreRefusal(c, 'unavailable');

      let productId: string;
      if (body.kind === 'plan') {
        if (await ownerOnFreePlan(ctx.db, owner)) return appStoreRefusal(c, 'free_upgrade_unavailable');
        if (await stripeBillsOwner(ctx.db, owner, now)) return appStoreRefusal(c, 'billed_elsewhere');
        // A change names the subscription StoreKit holds on this device. When it pays
        // for another account, Apple would change that account's plan, not this one's.
        const changed = body.originalTransactionId ? await findAppStorePurchaseLink(ctx.db, body.originalTransactionId) : undefined;
        if (changed && changed.clerkUserId !== owner) return appStoreRefusal(c, 'linked_to_another_account');
        // One App Store plan per owner. Another Apple ID on the device would start a
        // second subscription that Apple charges and we cannot refund, so only a change
        // of the subscription they already have goes ahead.
        const appStorePlan = await liveAppStorePlan(ctx.db, owner, now);
        if (appStorePlan && appStorePlan.originalTransactionId !== body.originalTransactionId) {
          return appStoreRefusal(c, 'billed_by_app_store');
        }
        // Past that check, `changed` is the live plan's subscription: its own plan is nothing to buy.
        if (appStorePlan && changed?.planSlug === body.planSlug) return appStoreRefusal(c, 'billed_by_app_store');
        const plan = appStorePlansForSale(loadRuntimeCatalog(ctx.env)).find((offer) => offer.planSlug === body.planSlug);
        if (!plan?.machines.some((machine) => machine.regionSlug === body.regionSlug)) {
          return appStoreRefusal(c, 'capacity_unavailable');
        }
        productId = plan.productId;
      } else {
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
        productId = matrixAppStoreCreditProductId(body.pack);
      }

      const appAccountToken = await ensureAppStoreAccountToken(ctx.db, owner, now);
      const intentId = randomUUID();
      await ctx.db.executor.insertInto('app_store_purchase_intents').values({
        intent_id: intentId,
        clerk_user_id: owner,
        kind: body.kind,
        product_id: productId,
        plan_slug: body.kind === 'plan' ? body.planSlug : null,
        region_slug: body.kind === 'plan' ? body.regionSlug : null,
        credit_pack: body.kind === 'credit' ? body.pack : null,
        created_at: now,
        expires_at: new Date(now.getTime() + INTENT_LIFETIME_MS),
      }).execute();
      return c.json({ intentId, productId, appAccountToken }, 201);
    } catch (err: unknown) {
      return appStoreFailure(c, 'intents', err);
    }
  });
}
