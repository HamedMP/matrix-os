import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { MATRIX_HOSTED_BILLING_REGION_SLUGS } from '@matrix-os/contracts';
import { z } from 'zod/v4';
import { getRuntimeAccessDecision, loadRuntimeCatalog, parseBillingEntitlementRecord } from '../billing.js';
import { isPreviewMachine } from '../customer-vps-preview.js';
import { getBillingEntitlement, listActiveUserMachinesByClerkId } from '../db.js';
import { appStorePlanServerType } from './plans-for-sale.js';
import { appStoreFailure, appStoreRefusal, readAppStoreRequest, type AppStoreRouteContext } from './route-helpers.js';
import { lockAppStoreOwner } from './store.js';
import { applyAppStoreEntitlement, chooseAppStoreRegion } from './subscription-state.js';
import { transactionWithPages } from './support-pages.js';

type RegionAnswer = { refusal: 'unavailable' | 'capacity_unavailable' } | { regionSlug: string | null };

const RegionRequestSchema = z.strictObject({ regionSlug: z.enum(MATRIX_HOSTED_BILLING_REGION_SLUGS) });

/**
 * `POST /billing/app-store/region`: where to build the computer of a plan
 * that reached us without a region (spec 2796: bought on another device, or
 * after the intent expired), chosen in the app before the build starts. Taken
 * once, only where the plan is sold, only from the owner the App Store bills,
 * and only before a computer exists; a region already chosen stands. Not
 * rate-limited: it writes once.
 */
export function registerAppStoreRegionRoute(app: Hono, ctx: AppStoreRouteContext): void {
  app.post('/region', bodyLimit({ maxSize: 1024 }), async (c) => {
    const request = await readAppStoreRequest(ctx, c, RegionRequestSchema);
    if (request instanceof Response) return request;
    const { owner, body } = request;
    const now = ctx.now();
    try {
      const chosen = await transactionWithPages(ctx.db, async (trx, pages): Promise<RegionAnswer> => {
        await lockAppStoreOwner(trx, owner);
        const entitlement = parseBillingEntitlementRecord(await getBillingEntitlement(trx, owner));
        if (entitlement?.source !== 'app_store' || !entitlement.appStoreOriginalTransactionId
          || !getRuntimeAccessDecision(entitlement, now).runtimeProxyAllowed) return { refusal: 'unavailable' };
        const subscription = await trx.executor.selectFrom('app_store_subscriptions')
          .select(['original_transaction_id', 'clerk_user_id', 'plan_slug', 'status', 'expires_at', 'grace_expires_at', 'environment', 'region_slug'])
          .where('original_transaction_id', '=', entitlement.appStoreOriginalTransactionId)
          .where('clerk_user_id', '=', owner)
          .executeTakeFirst();
        if (!subscription) return { refusal: 'unavailable' };
        if (subscription.region_slug) return { regionSlug: subscription.region_slug };
        // A computer that already runs (built before regions were stored, or taken over from Stripe)
        // stays where it is: a region chosen now would disagree with it.
        const machines = await listActiveUserMachinesByClerkId(trx, owner);
        if (machines.some((machine) => !isPreviewMachine(machine))) return { refusal: 'unavailable' };
        const runtimeCatalog = loadRuntimeCatalog(ctx.env);
        if (!appStorePlanServerType(runtimeCatalog, subscription.plan_slug, body.regionSlug)) {
          return { refusal: 'capacity_unavailable' };
        }
        const updated = { ...subscription, ...await chooseAppStoreRegion(trx, subscription, body.regionSlug) };
        // The entitlement's server type follows the region, in the same transaction.
        await applyAppStoreEntitlement(trx, { clerkUserId: owner, subscription: updated, runtimeCatalog, freeOwner: false, pages, now });
        return { regionSlug: updated.region_slug };
      });
      if ('refusal' in chosen) return appStoreRefusal(c, chosen.refusal);
      return c.json({ regionSlug: chosen.regionSlug }, 200);
    } catch (err: unknown) {
      return appStoreFailure(c, 'region', err);
    }
  });
}
