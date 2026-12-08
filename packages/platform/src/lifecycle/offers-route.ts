import { Hono, type Context } from 'hono';
import { z } from 'zod/v4';
import { BillingOffersSchema, type FreeOfferState } from '@matrix-os/contracts/lifecycle';
import { LIFECYCLE_UNAVAILABLE, lifecycleSwitchOpen } from './feature-gate.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { loadRuntimeCatalog, offeredMachines, selectedMachineCatalog } from '../billing.js';
import { createFreeTierIdleSleepMinutesResolver } from '../free-tier/config.js';

/**
 * `GET /billing/offers` (spec 2792 LC-5): which Free card this owner sees.
 * Paid plan cards render from the bundled catalog first, then take the memory
 * this reports, which is what checkout sells here.
 */
const OffersViewSchema = z.literal("free-sleep").optional();

export interface BillingOffersRouteDeps {
  env: NodeJS.ProcessEnv;
  /** PostHog switch `studio-v2-lifecycle`; absent behaves as unconfigured (env decides). */
  flags?: ServerFeatureFlags;
  resolveClerkUserId(c: Context): Promise<string | null>;
  /** Absent when this deployment has no free provisioner: the offer is `unavailable`. */
  freeOfferState?: (clerkUserId: string) => Promise<FreeOfferState>;
  now?: () => Date;
  logError?: (message: string, error: unknown) => void;
}

export function createBillingOffersRoutes(deps: BillingOffersRouteDeps): Hono {
  const app = new Hono();
  const runtimeCatalog = loadRuntimeCatalog(deps.env);
  const now = deps.now ?? (() => new Date());
  const resolveIdleSleepMinutes = createFreeTierIdleSleepMinutesResolver(deps);
  const logError = deps.logError ?? ((message: string, error: unknown) => {
    console.error(message, error instanceof Error ? error.name : typeof error);
  });

  app.get('/offers', async (c) => {
    const view = OffersViewSchema.safeParse(c.req.query('view'));
    if (!view.success) return c.json({ error: 'Invalid offers view' }, 400);
    const sleepOnly = view.data === 'free-sleep';
    const owner = await deps.resolveClerkUserId(c);
    if (!sleepOnly && !await lifecycleSwitchOpen(deps, owner)) return c.json(LIFECYCLE_UNAVAILABLE, 503);
    if (!owner) return c.json({ error: 'Unauthorized' }, 401);
    let state: FreeOfferState = 'unavailable';
    if (!sleepOnly && deps.freeOfferState) {
      try {
        state = await deps.freeOfferState(owner);
      } catch (error: unknown) {
        // A failed read never shows an error card: the slot falls back to unavailable.
        logError('[platform] free offer state failed', error);
        state = 'unavailable';
      }
    }
    const body = BillingOffersSchema.parse({
      free: { state, region: 'eu', idleSleepMinutes: await resolveIdleSleepMinutes() },
      catalog: selectedMachineCatalog(deps.env),
      // From the catalog checkout reads, so a custom catalog's memory is the one shown.
      machines: sleepOnly ? undefined : offeredMachines(runtimeCatalog),
      observedAt: now().toISOString(),
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json(body);
  });

  return app;
}
