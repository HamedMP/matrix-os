import { Hono, type Context } from 'hono';
import {
  FLEET_ADMIN_REQUEST_HEADER,
  FleetAdminSessionResponseSchema,
} from '@matrix-os/contracts/fleet-admin';
import type { FleetAdminAuth } from './auth.js';
import { FleetAdminError, fleetAdminErrorResponse } from './errors.js';

/**
 * Spec 2731 §5 (ENG-623): the fleet admin API, mounted at `/api/admin/fleet`
 * ahead of personal session routing so it is always served by the platform
 * and never proxied to a customer VPS.
 */
export interface FleetAdminRoutesOptions {
  auth: FleetAdminAuth;
  /** Exact origins whose cookie-authenticated mutations are accepted (the app domain). */
  allowedOrigins: readonly string[];
  logError: (context: string, err: unknown) => void;
}

const SAFE_METHODS = new Set(['GET', 'HEAD']);

/**
 * Cookie-authenticated browsers are the CSRF risk: a mutation must carry the
 * admin header, a JSON body type, and an allowed Origin. Device bearers carry
 * no cookie, but still need the header and JSON type.
 */
export function assertFleetMutationRequest(c: Context, allowedOrigins: readonly string[]): void {
  if (SAFE_METHODS.has(c.req.method)) return;
  if (c.req.header(FLEET_ADMIN_REQUEST_HEADER) !== '1') throw new FleetAdminError('forbidden');
  const contentType = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') throw new FleetAdminError('invalid_request');
  if (c.req.header('cookie')) {
    const origin = c.req.header('origin');
    if (!origin || !allowedOrigins.includes(origin)) throw new FleetAdminError('forbidden');
  }
}

export function createFleetAdminRoutes(options: FleetAdminRoutesOptions): Hono {
  const app = new Hono();

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    assertFleetMutationRequest(c, options.allowedOrigins);
    await next();
  });

  app.onError((err, c) => fleetAdminErrorResponse(c, err, options.logError));

  app.get('/session', async (c) => {
    if (Object.keys(c.req.query()).length > 0) throw new FleetAdminError('invalid_request');
    const actor = await options.auth.authorize(c);
    return c.json(FleetAdminSessionResponseSchema.parse({
      actorId: actor.actorId,
      role: actor.role,
      permissions: actor.permissions,
      features: actor.features,
    }), 200);
  });

  // Unknown admin paths end here: they must never fall through to personal
  // session routing and reach a customer VPS.
  app.all('*', () => { throw new FleetAdminError('not_found'); });

  return app;
}
