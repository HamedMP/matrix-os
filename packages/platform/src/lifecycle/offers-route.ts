import { Hono, type Context } from 'hono';
import { BillingOffersSchema, type FreeOfferState } from '@matrix-os/contracts/lifecycle';
import { LIFECYCLE_UNAVAILABLE, lifecycleSwitchOpen } from './feature-gate.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { loadRuntimeCatalog, offeredMachines, selectedMachineCatalog } from '../billing.js';
import { loadFreeTierIdleSleepMinutes } from '../free-tier/config.js';
import { resolveBuilderAvailability, type BuilderAvailabilityReader } from './builder-availability.js';

/**
 * `GET /billing/offers` (spec 2792 LC-5): which Free card this owner sees, and
 * whether a Builder can be built now (LC-3). Paid plan cards render from the
 * bundled catalog first, then take the memory this reports, which is what
 * checkout sells here.
 */
export interface BillingOffersRouteDeps {
  env: NodeJS.ProcessEnv;
  /** PostHog switch `studio-v2-lifecycle`; absent behaves as unconfigured (env decides). */
  flags?: ServerFeatureFlags;
  resolveClerkUserId(c: Context): Promise<string | null>;
  /** Absent when this deployment has no free provisioner: the offer is `unavailable`. */
  freeOfferState?: (clerkUserId: string) => Promise<FreeOfferState>;
  /** Read-only metal capacity for one Builder; absent means this deployment has no metal. */
  builderAvailability?: BuilderAvailabilityReader;
  now?: () => Date;
  logError?: (message: string, error: unknown) => void;
}

export function createBillingOffersRoutes(deps: BillingOffersRouteDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  // The same value the sleeper reads; an invalid setting fails here at startup, as it does there.
  const idleSleepMinutes = loadFreeTierIdleSleepMinutes(deps.env);
  const logError = deps.logError ?? ((message: string, error: unknown) => {
    console.error(message, error instanceof Error ? error.name : typeof error);
  });

  app.get('/offers', async (c) => {
    const owner = await deps.resolveClerkUserId(c);
    if (!await lifecycleSwitchOpen(deps, owner)) return c.json(LIFECYCLE_UNAVAILABLE, 503);
    if (!owner) return c.json({ error: 'Unauthorized' }, 401);
    let state: FreeOfferState = 'unavailable';
    if (deps.freeOfferState) {
      try {
        state = await deps.freeOfferState(owner);
      } catch (error: unknown) {
        // A failed read never shows an error card: the slot falls back to unavailable.
        logError('[platform] free offer state failed', error);
        state = 'unavailable';
      }
    }
    const availability = await resolveBuilderAvailability({ env: deps.env, read: deps.builderAvailability, logError });
    const body = BillingOffersSchema.parse({
      free: { state, region: 'eu', idleSleepMinutes },
      builder: { availability },
      catalog: selectedMachineCatalog(deps.env),
      // From the catalog checkout reads, so a custom catalog's memory is the one shown.
      machines: offeredMachines(loadRuntimeCatalog(deps.env)),
      observedAt: now().toISOString(),
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json(body);
  });

  return app;
}
