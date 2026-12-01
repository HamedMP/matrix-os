import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { z } from 'zod/v4';
import {
  FLEET_ADMIN_BODY_LIMIT_BYTES,
  FleetAppBuildBootstrapRequestSchema,
  FleetGrantBootstrapRequestSchema,
} from '@matrix-os/contracts/fleet-admin';
import type { PlatformDB } from '../db.js';
import { timingSafeTokenEquals } from '../platform-token.js';
import { bootstrapFleetAppBuild, bootstrapFleetOwner } from './store.js';

const MIN_OPERATOR_SECRET_LENGTH = 32;

/**
 * Spec 2731 §5.3: operator bootstrap, authenticated with the platform
 * operator credential. It can only create the first owner grant and approve
 * the first app build; every later grant and approval goes through the
 * audited, step-up-protected action flow.
 */
export function createFleetAdminOperatorRoutes(options: {
  db: PlatformDB;
  operatorSecret: string;
  now?: () => Date;
  logError: (context: string, err: unknown) => void;
}): Hono {
  const now = options.now ?? (() => new Date());
  const app = new Hono();
  const limit = bodyLimit({
    maxSize: FLEET_ADMIN_BODY_LIMIT_BYTES,
    onError: (c) => c.json({ error: 'invalid_request' }, 413),
  });

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (options.operatorSecret.length < MIN_OPERATOR_SECRET_LENGTH) return c.json({ error: 'unavailable' }, 503);
    const authorization = c.req.header('authorization');
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
    if (!timingSafeTokenEquals(token, options.operatorSecret)) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });

  app.onError((err, c) => {
    options.logError('[fleet-admin] operator route failed', err);
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'internal' }, 500);
  });

  app.post('/grants', limit, async (c) => {
    const body = await readBody(c, FleetGrantBootstrapRequestSchema);
    if (!body) return c.json({ error: 'invalid_request' }, 400);
    const outcome = await bootstrapFleetOwner(options.db, { clerkUserId: body.clerkUserId, now: now() });
    return outcome === 'created' ? c.json({ status: 'created' }, 201) : c.json({ error: 'conflict' }, 409);
  });

  app.post('/app-builds', limit, async (c) => {
    const body = await readBody(c, FleetAppBuildBootstrapRequestSchema);
    if (!body) return c.json({ error: 'invalid_request' }, 400);
    const outcome = await bootstrapFleetAppBuild(options.db, { ...body, now: now() });
    return outcome === 'created' ? c.json({ status: 'created' }, 201) : c.json({ error: 'conflict' }, 409);
  });

  return app;
}

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
