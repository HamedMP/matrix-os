import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { sql } from 'kysely';
import type { AnyDb } from './schema.js';
import {
  AppShareActivityAppSlugSchema, AppShareActivityDeleteQuerySchema, AppShareActivityPeopleQuerySchema,
  AppShareActivityPeopleResponseSchema, AppShareActivityQuerySchema, AppShareActivityResponseSchema,
} from '@matrix-os/contracts/app-share-activity';
import { SafeHandleSchema } from '../customer-vps-schema.js';
import { getRunningUserMachineByHandle, type PlatformDB } from '../db.js';
import { buildPlatformVerificationToken, timingSafeTokenEquals } from '../platform-token.js';
import { createBoundedRateLimiter } from '../request-admission.js';
import { buildPlatformUserProof } from '../session-routing-websocket.js';
import { InvalidActivityCursorError, readAppShareActivity, readAppSharePeople, type OwnerApp } from './read-model.js';
import { deleteAppActivity } from './recorder.js';
import { siteAppShareRef } from './signals.js';

const UNAVAILABLE = 'Activity unavailable';
const DEFAULT_PEOPLE_PAGE = 50;

class ActivityRouteError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 429) {
    super('Activity route refused');
    this.name = 'ActivityRouteError';
  }
}

/**
 * Owner-only reads of shared-app activity for the owner's gateway. The VPS
 * machine bearer (`UPGRADE_TOKEN`, derived from the handle) authenticates the
 * gateway exactly as the internal Integrations routes do; the owner is the
 * machine's account, and every query is scoped to that owner and machine.
 * A machine with collaborators must also present the owner's signed delegation.
 */
export function createAppActivityRoutes(options: { db: PlatformDB; platformSecret: string; now?: () => Date }): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());
  const limiter = createBoundedRateLimiter(120);
  const db = options.db.kysely as unknown as AnyDb;

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.onError((error, c) => {
    if (error instanceof ActivityRouteError) {
      const message = error.status === 400 ? 'Invalid request' : error.status === 429 ? 'Too many requests'
        : error.status === 404 ? 'Unknown handle' : error.status === 403 ? 'Forbidden' : 'Unauthorized';
      return c.json({ error: message }, error.status);
    }
    if (error instanceof InvalidActivityCursorError) return c.json({ error: 'Invalid request' }, 400);
    console.warn('[app-activity] owner read failed', error instanceof Error ? error.name : 'UnknownError');
    return c.json({ error: UNAVAILABLE }, 503);
  });

  async function owner(c: Context, runtimeSlot: string | undefined): Promise<OwnerApp> {
    const handle = SafeHandleSchema.safeParse(c.req.param('handle'));
    const slug = AppShareActivityAppSlugSchema.safeParse(c.req.param('appSlug'));
    if (!handle.success || !slug.success) throw new ActivityRouteError(400);
    if (options.platformSecret.length < 32) throw new Error('PlatformSecretUnavailable');
    const authorization = c.req.header('authorization');
    const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
    if (!timingSafeTokenEquals(bearer, buildPlatformVerificationToken(handle.data, options.platformSecret))) {
      throw new ActivityRouteError(401);
    }
    if (!limiter.check(handle.data)) throw new ActivityRouteError(429);
    const machine = await getRunningUserMachineByHandle(options.db, handle.data, runtimeSlot);
    if (!machine?.clerkUserId) throw new ActivityRouteError(404);
    const delegatedId = c.req.header('x-platform-user-id');
    const delegatedProof = c.req.header('x-platform-verified');
    if (machine.accessClerkUserIds.length > 0 || delegatedId !== undefined || delegatedProof !== undefined) {
      // Collaborators reach the owner's gateway too: only the owner's own signed delegation reads activity.
      if (delegatedId !== machine.clerkUserId || !timingSafeTokenEquals(delegatedProof,
        buildPlatformUserProof(handle.data, machine.clerkUserId, options.platformSecret))) {
        throw new ActivityRouteError(403);
      }
    }
    return { ownerId: machine.clerkUserId, appRef: siteAppShareRef(machine.machineId, slug.data) };
  }

  // Reads stay under the gateway's 10 s proxy timeout.
  function bounded<T>(read: (trx: AnyDb) => Promise<T>): Promise<T> {
    return db.transaction().execute(async (trx) => {
      await sql`SET LOCAL statement_timeout = '8s'`.execute(trx);
      return read(trx);
    });
  }

  function query<T>(c: Context, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }): T {
    const parsed = schema.safeParse(c.req.query());
    if (!parsed.success) throw new ActivityRouteError(400);
    return parsed.data;
  }

  app.get('/:appSlug/people', async (c) => {
    const input = query(c, AppShareActivityPeopleQuerySchema);
    const target = await owner(c, input.runtimeSlot);
    const page = await bounded((trx) => readAppSharePeople(trx, target, {
      limit: input.limit ?? DEFAULT_PEOPLE_PAGE, ...(input.cursor ? { cursor: input.cursor } : {}),
    }));
    return c.json(AppShareActivityPeopleResponseSchema.parse(page));
  });

  app.get('/:appSlug', async (c) => {
    const input = query(c, AppShareActivityQuerySchema);
    const target = await owner(c, input.runtimeSlot);
    const activity = await bounded((trx) => readAppShareActivity(trx, target, Number(input.range) as 7 | 30 | 90, now()));
    return c.json(AppShareActivityResponseSchema.parse(activity));
  });

  app.delete('/:appSlug', bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: 'Invalid request' }, 413) }), async (c) => {
    const input = query(c, AppShareActivityDeleteQuerySchema);
    const target = await owner(c, input.runtimeSlot);
    await db.transaction().execute((trx) => deleteAppActivity(trx, target.ownerId, target.appRef));
    return c.body(null, 204);
  });

  return app;
}

/** Mount before session routing so the machine bearer reaches this guard, never the tenant proxy. */
export function registerAppActivityRoutes(app: Hono<any>, options: { db: PlatformDB; platformSecret: string; now?: () => Date }): void {
  app.route('/internal/containers/:handle/app-activity', createAppActivityRoutes(options));
}
