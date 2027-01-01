import { randomBytes } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { isPilotCohortMember, type PilotCohortPolicy } from '@matrix-os/contracts';
import type { ClerkAuth } from './clerk-auth.js';
import { connectedAppsPage } from './device-app-pages.js';
import { DeviceAppRenewalTokenSchema, type DeviceAppGrants } from './device-app-grants.js';

const BODY_LIMIT = 1024;
const RenewSchema = z.strictObject({ renewalToken: DeviceAppRenewalTokenSchema, nextRenewalToken: DeviceAppRenewalTokenSchema })
  .refine((body) => body.renewalToken !== body.nextRenewalToken);
const SignOutSchema = z.strictObject({ renewalToken: DeviceAppRenewalTokenSchema });

export interface DeviceAppRoutesConfig {
  grants: DeviceAppGrants;
  clerkAuth?: ClerkAuth;
  pilotCohortPolicy?: PilotCohortPolicy;
  /** The device sign-in's own limit per address, shared with its other routes. */
  withinRateLimit(c: Context): boolean;
  applyPageHeaders(c: Context, scriptNonce: string): void;
}

export function registerDeviceAppRoutes(app: Hono, config: DeviceAppRoutesConfig): void {
  const limit = bodyLimit({ maxSize: BODY_LIMIT, onError: (c) => c.json({ error: 'request_too_large' }, 413) });

  async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
    try {
      const parsed = schema.safeParse(await c.req.json());
      return parsed.success ? parsed.data : null;
    } catch (err: unknown) {
      if (err instanceof SyntaxError) return null;
      throw err;
    }
  }

  /** The person in the browser. Only an explicit Clerk bearer, so no other site can act through a cookie. */
  async function person(c: Context): Promise<string | null> {
    const header = c.req.header('authorization');
    if (!config.clerkAuth || !header?.startsWith('Bearer ')) return null;
    const token = config.clerkAuth.extractToken(header, undefined);
    const result = token ? await config.clerkAuth.verify(token) : null;
    const userId = result?.authenticated ? result.userId : undefined;
    return userId && isPilotCohortMember(config.pilotCohortPolicy ?? { status: 'disabled' }, userId) ? userId : null;
  }

  function guarded(route: string, handler: (c: Context) => Promise<Response>) {
    return async (c: Context): Promise<Response> => {
      c.header('Cache-Control', 'no-store');
      if (!config.withinRateLimit(c)) return c.json({ error: 'too_many_requests' }, 429);
      try {
        return await handler(c);
      } catch (err: unknown) {
        console.error(`[device-app] ${route} failed:`, err instanceof Error ? err.message : String(err));
        return c.json({ error: 'server_error' }, 500);
      }
    };
  }

  app.post('/api/auth/device/renew', limit, guarded('renew', async (c) => {
    const body = await readBody(c, RenewSchema);
    if (!body) return c.json({ error: 'invalid_request' }, 400);
    const renewed = await config.grants.renew(body.renewalToken, body.nextRenewalToken);
    return renewed ? c.json(renewed) : c.json({ error: 'sign_in_ended' }, 401);
  }));

  app.post('/api/auth/device/sign-out', limit, guarded('sign-out', async (c) => {
    const body = await readBody(c, SignOutSchema);
    if (!body) return c.json({ error: 'invalid_request' }, 400);
    await config.grants.signOut(body.renewalToken);
    return c.json({ signedOut: true });
  }));

  app.get('/api/auth/device/apps', guarded('list', async (c) => {
    const userId = await person(c);
    return userId ? c.json({ apps: await config.grants.list(userId) }) : c.json({ error: 'unauthorized' }, 401);
  }));

  app.delete('/api/auth/device/apps/:id', limit, guarded('end', async (c) => {
    const userId = await person(c);
    if (!userId) return c.json({ error: 'unauthorized' }, 401);
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'invalid_request' }, 400);
    await config.grants.end(userId, id.data);
    return c.json({ ended: true });
  }));

  app.get('/auth/device/apps', (c) => {
    const nonce = randomBytes(16).toString('base64');
    c.header('Cache-Control', 'no-store');
    config.applyPageHeaders(c, nonce);
    return c.html(connectedAppsPage(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? null, nonce));
  });
}
