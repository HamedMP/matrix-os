import { Hono } from 'hono';
import type { RuntimeGrowthState } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import type { GrowthGates } from './flags.js';
import { authenticateRuntime } from './milestone-runtime-routes.js';
import { growthError } from './waitlist-routes.js';

/**
 * Runtime growth state for the 81.4 card (spec 2793 R-FR-1, R-FR-5): whether
 * the owner is on the free plan (stored free entitlement) and already
 * activated. Runtime bearer bound to the handle; ids only.
 */
export function createRuntimeStateRoutes(deps: { db: PlatformDB; platformSecret: string; gates: GrowthGates }): Hono {
  const app = new Hono();
  app.get('/internal/growth/runtimes/:handle/state', async (c) => {
    try {
      const machine = await authenticateRuntime(c, deps.db, deps.platformSecret);
      if (!machine) return growthError(c, 401, 'unauthorized');
      if (!await deps.gates.enabled('firstAgent', machine.clerkUserId)) return growthError(c, 503, 'unavailable');
      const [entitlement, activated] = await Promise.all([
        deps.db.executor.selectFrom('billing_entitlements').select('source')
          .where('clerk_user_id', '=', machine.clerkUserId).executeTakeFirst(),
        deps.db.executor.selectFrom('growth_owner_milestones').select('milestone')
          .where('clerk_user_id', '=', machine.clerkUserId).where('milestone', '=', 'activated').executeTakeFirst(),
      ]);
      const body: RuntimeGrowthState = { free: entitlement?.source === 'free', activated: Boolean(activated) };
      return c.json(body);
    } catch (error: unknown) {
      console.error('[growth] runtime state failed', error instanceof Error ? error.name : 'unknown');
      return growthError(c, 503, 'unavailable');
    }
  });
  return app;
}
