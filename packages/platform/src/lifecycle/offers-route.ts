import { Hono, type Context } from 'hono';
import { BillingOffersSchema, type FreeOfferState } from '@matrix-os/contracts/lifecycle';
import { LIFECYCLE_UNAVAILABLE, featureGateOpen } from './feature-gate.js';

/**
 * `GET /billing/offers` (spec 2792 LC-5): which Free card this owner sees.
 * Paid plan cards render from the bundled catalog and never wait on this.
 */
export interface BillingOffersRouteDeps {
  env: NodeJS.ProcessEnv;
  resolveClerkUserId(c: Context): Promise<string | null>;
  /** Absent when this deployment has no free provisioner: the offer is `unavailable`. */
  freeOfferState?: (clerkUserId: string) => Promise<Exclude<FreeOfferState, 'unavailable'>>;
  now?: () => Date;
  logError?: (message: string, error: unknown) => void;
}

export function createBillingOffersRoutes(deps: BillingOffersRouteDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  const logError = deps.logError ?? ((message: string, error: unknown) => {
    console.error(message, error instanceof Error ? error.name : typeof error);
  });

  app.get('/offers', async (c) => {
    if (!featureGateOpen(deps.env)) return c.json(LIFECYCLE_UNAVAILABLE, 503);
    const owner = await deps.resolveClerkUserId(c);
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
    const body = BillingOffersSchema.parse({ free: { state, region: 'eu' }, observedAt: now().toISOString() });
    c.header('Cache-Control', 'private, no-store');
    return c.json(body);
  });

  return app;
}
