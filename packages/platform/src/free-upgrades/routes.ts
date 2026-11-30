import { MATRIX_HOSTED_BILLING_PLANS, MATRIX_HOSTED_BILLING_PLAN_SLUGS, resolveMatrixMachineProfile } from '@matrix-os/contracts';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { CheckoutBillingRegionSlugSchema } from '../billing/checkout-schemas.js';
import { resolvePriceId } from '../billing/checkout-support.js';
import type { PlatformDB } from '../db.js';
import { activeFreeSource, getFreeUpgradeStatus, holdFreeUpgrade } from './holds.js';

const HoldRequest = z.strictObject({
  planSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
  regionSlug: CheckoutBillingRegionSlugSchema,
});

export function createFreeUpgradeRoutes(options: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  resolveOwner: (context: Context) => Promise<string | null>;
  admission?: (owner: string) => Promise<boolean>;
}): Hono {
  const app = new Hono();

  app.get('/availability', async (c) => {
    c.header('Cache-Control', 'no-store');
    const owner = await options.resolveOwner(c);
    if (!owner) return c.json({ code: 'unauthorized' }, 401);
    try {
      const admitted = await options.admission?.(owner);
      return c.json({ available: Boolean(admitted && await activeFreeSource(options.db, owner)) });
    } catch (error: unknown) {
      console.error('[billing] free upgrade availability failed:', error instanceof Error ? error.name : typeof error);
      return c.json({ code: 'unavailable' }, 503);
    }
  });

  app.post('/hold', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const owner = await options.resolveOwner(c);
    if (!owner) return c.json({ code: 'unauthorized' }, 401);
    try {
      if (!await options.admission?.(owner)) return c.json({ code: 'unavailable' }, 503);
      const selection = HoldRequest.safeParse(await c.req.json());
      if (!selection.success) return c.json({ code: 'invalid_request' }, 400);
      const { planSlug, regionSlug } = selection.data;
      const plan = MATRIX_HOSTED_BILLING_PLANS.find((candidate) => candidate.slug === planSlug);
      const profile = resolveMatrixMachineProfile(planSlug, regionSlug);
      const priceId = resolvePriceId(options.env, planSlug, 'monthly');
      if (!plan || !profile || !priceId) return c.json({ code: 'capacity_unavailable' }, 503);

      const result = await holdFreeUpgrade(options.db, {
        owner, quote: { ...profile, monthlyUsd: plan.monthlyUsd }, priceId, now: options.now(),
      }, options.env);
      if (!('hold' in result)) return c.json({ code: result.outcome }, 409);
      return c.json(result.hold, result.outcome === 'created' ? 201 : 200);
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ code: 'invalid_request' }, 400);
      console.error('[billing] free upgrade hold failed:', error instanceof Error ? error.name : typeof error);
      return c.json({ code: 'unavailable' }, 503);
    }
  });

  app.get('/status', async (c) => {
    c.header('Cache-Control', 'no-store');
    const owner = await options.resolveOwner(c);
    if (!owner) return c.json({ code: 'unauthorized' }, 401);
    try {
      return c.json(await getFreeUpgradeStatus(options.db, owner, options.now()));
    } catch (error: unknown) {
      console.error('[billing] free upgrade status failed:', error instanceof Error ? error.name : typeof error);
      return c.json({ code: 'unavailable' }, 503);
    }
  });

  return app;
}
