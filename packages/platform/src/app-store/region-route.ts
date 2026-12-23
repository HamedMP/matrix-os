import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { MATRIX_HOSTED_BILLING_REGION_SLUGS } from '@matrix-os/contracts';
import { z } from 'zod/v4';
import { loadRuntimeCatalog } from '../billing.js';
import { setAppStoreRegionOnce } from './region-choice.js';
import { appStoreFailure, appStoreRefusal, readAppStoreRequest, type AppStoreRouteContext } from './route-helpers.js';
import { lockAppStoreOwner } from './store.js';
import { transactionWithPages } from './support-pages.js';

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
      const chosen = await transactionWithPages(ctx.db, async (trx, pages) => {
        await lockAppStoreOwner(trx, owner);
        return setAppStoreRegionOnce(trx, {
          clerkUserId: owner, regionSlug: body.regionSlug, runtimeCatalog: loadRuntimeCatalog(ctx.env), pages, now,
        });
      });
      if ('refusal' in chosen) return appStoreRefusal(c, chosen.refusal);
      return c.json({ regionSlug: chosen.regionSlug }, 200);
    } catch (err: unknown) {
      return appStoreFailure(c, 'region', err);
    }
  });
}
