import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Kysely } from 'kysely';
import { z } from 'zod/v4';
import { AccountOwnerIdSchema } from '../account-deletion/owner-id.js';
import type { ClerkAuth } from '../clerk-auth.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import {
  PUSH_RATE_HOUR_MS,
  PUSH_REGISTRATIONS_PER_HOUR,
  consumePushRateWindow,
  deleteExpoPushDevice,
  listActivePushDevices,
  pushRegisterRateScope,
  registerExpoPushDevice,
} from './repository.js';
import type { PushDevicesDatabase } from './schema.js';

export const PUSH_DEVICES_PATH = '/api/push/devices';
const REGISTER_BODY_LIMIT = 4 * 1024;
const DELETE_BODY_LIMIT = 1024;
const MAX_BEARER_LENGTH = 16_384;

export const EXPO_PUSH_TOKEN = /^ExponentPushToken\[[A-Za-z0-9_-]{16,64}\]$/;
// C0 and C1 controls plus bidirectional embeddings, overrides and isolates.
const LABEL_STRIPPED = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const HAS_CONTROL = /\p{Cc}/u;

const ExpoRegistrationSchema = z.strictObject({
  kind: z.literal('expo'),
  token: z.string().regex(EXPO_PUSH_TOKEN),
  identity: z.string().min(1).max(512),
  platform: z.enum(['ios', 'android']),
  label: z.string().max(256).transform((label) => label.replace(LABEL_STRIPPED, '').trim()).pipe(z.string().min(1).max(64)),
  appVersion: z.string().min(1).max(32).refine((version) => !HAS_CONTROL.test(version)).optional(),
});

/** Discriminated on `kind`; C7 adds `webpush`. */
export const PushDeviceRegistrationSchema = z.discriminatedUnion('kind', [ExpoRegistrationSchema]);
export const PushDeviceRemovalSchema = z.strictObject({ token: z.string().regex(EXPO_PUSH_TOKEN) });

export interface PushDeviceRouteOptions {
  db: Kysely<PushDevicesDatabase>;
  /** The platform's Clerk verifier. Without it every request answers a generic 503. */
  clerk?: Pick<ClerkAuth, 'verify'>;
  now?: () => Date;
}

type Env = { Variables: { pushDeviceUserId: string } };

const invalid = (c: Context) => c.json({ error: 'invalid_request' }, 400);
const unavailable = (c: Context) => c.json({ error: 'unavailable' }, 503);

function failure(c: Context, operation: string, error: unknown) {
  // Error names only: messages can carry SQL, tokens or identities.
  logEvent('ERROR', 'push_devices.request_failed', { operation, errorName: errorNameOf(error) });
  return unavailable(c);
}

async function readJson(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return { ok: false };
    throw error;
  }
}

/**
 * `POST/GET/DELETE /api/push/devices` (spec 652 C1). Bearer Clerk sessions
 * only: the phone app sends one, and refusing cookie sessions means a
 * cross-site form can never register a device into someone's account.
 * Mount before session routing so these paths never reach a computer.
 */
export function registerPushDeviceRoutes(app: Hono<any>, options: PushDeviceRouteOptions): void {
  const now = options.now ?? (() => new Date());
  const routes = new Hono<Env>();

  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  });

  const authenticate: MiddlewareHandler<Env> = async (c, next) => {
    if (!options.clerk) return unavailable(c);
    const header = c.req.header('authorization');
    if (!header?.startsWith('Bearer ') || header.length > MAX_BEARER_LENGTH) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    let userId: string | undefined;
    try {
      const result = await options.clerk.verify(header.slice('Bearer '.length).trim());
      if (result.authenticated) userId = result.userId;
    } catch (error: unknown) {
      logEvent('WARNING', 'push_devices.auth_failed', { errorName: errorNameOf(error) });
    }
    if (!userId || !AccountOwnerIdSchema.safeParse(userId).success) return c.json({ error: 'unauthorized' }, 401);
    c.set('pushDeviceUserId', userId);
    await next();
  };

  routes.post('/', authenticate, bodyLimit({ maxSize: REGISTER_BODY_LIMIT, onError: invalid }), async (c) => {
    const body = await readJson(c);
    if (!body.ok) return invalid(c);
    const parsed = PushDeviceRegistrationSchema.safeParse(body.value);
    if (!parsed.success) return invalid(c);
    const userId = c.get('pushDeviceUserId');
    const at = now();
    try {
      const allowed = await consumePushRateWindow(options.db, {
        scope: pushRegisterRateScope(userId), limit: PUSH_REGISTRATIONS_PER_HOUR, windowMs: PUSH_RATE_HOUR_MS, now: at,
      });
      if (!allowed) return c.json({ error: 'rate_limited' }, 429);
      const { token, identity, platform, label, appVersion } = parsed.data;
      const device = { clerkUserId: userId, token, identity, platform, label, ...(appVersion ? { appVersion } : {}) };
      return c.json(await registerExpoPushDevice(options.db, device, at), 200);
    } catch (error: unknown) {
      return failure(c, 'register', error);
    }
  });

  routes.get('/', authenticate, async (c) => {
    try {
      return c.json({ devices: await listActivePushDevices(options.db, c.get('pushDeviceUserId')) }, 200);
    } catch (error: unknown) {
      return failure(c, 'list', error);
    }
  });

  routes.delete('/', authenticate, bodyLimit({ maxSize: DELETE_BODY_LIMIT, onError: invalid }), async (c) => {
    const body = await readJson(c);
    if (!body.ok) return invalid(c);
    const parsed = PushDeviceRemovalSchema.safeParse(body.value);
    if (!parsed.success) return invalid(c);
    try {
      await deleteExpoPushDevice(options.db, c.get('pushDeviceUserId'), parsed.data.token, now());
      return c.body(null, 204);
    } catch (error: unknown) {
      return failure(c, 'delete', error);
    }
  });

  app.route(PUSH_DEVICES_PATH, routes);
}
