import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Kysely } from 'kysely';
import { MatrixComputerHandleSchema } from '@matrix-os/contracts';
import { getContainer, getRunningUserMachineForBearer, type PlatformDB } from '../db.js';
import { matchRuntimeBearerForHandle } from '../runtime-auth.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import type { ExpoPushClient } from './expo-client.js';
import {
  RelayDismissBodySchema,
  RelayPushBodySchema,
  buildRelayDismissMessages,
  buildRelayPushMessage,
  RELAY_CONTRACT,
  type RelayResult,
} from './relay-messages.js';
import {
  disableUnregisteredDevices,
  isDeviceNotRegistered,
  isRetryableExpoError,
  matchRelayDevices,
  phonesBarredFromDirectSend,
  queueRelaySends,
  settleRelaySends,
} from './relay-repository.js';
import { consumePushRateWindow } from './repository.js';
import type { PushDevicesDatabase } from './schema.js';

export const NOTIFICATION_RELAY_PATH = '/internal/containers/:handle/notifications';
export const RELAY_SENDS_PER_MINUTE = 10;
export const RELAY_SENDS_PER_HOUR = 60;
/** How long a computer waits before retrying an event Expo rate-limited for one of its phones. */
export const EXPO_RATE_LIMIT_RETRY_SECONDS = 30;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const RELAY_BODY_LIMIT = 8 * 1024;
const MAX_AUTHORIZATION_LENGTH = 16_384;

export type RelayCaller =
  | { ok: true; clerkUserId: string }
  | { ok: false; status: 401 | 403 | 503 };

/**
 * Resolves a relay call's computer to its owner. Only the computer's own
 * bearer counts; no header can name a device, token, identity or user.
 */
export type RelayCallerGuard = (handle: string, authorization: string | undefined) => Promise<RelayCaller>;

/**
 * The internal-container guard for relay calls: the hosted handle-wide bearer
 * `HMAC(platformSecret, handle)` or an owned computer's own epoch-bound bearer
 * (both compared in constant time), then the running machine record that
 * bearer belongs to. Its `clerkUserId` is the only owner a call can reach.
 */
export function createRelayCallerGuard(db: PlatformDB, platformSecret: string): RelayCallerGuard {
  return async (handle, authorization) => {
    if (!platformSecret) return { ok: false, status: 503 };
    if (!authorization?.startsWith('Bearer ') || authorization.length > MAX_AUTHORIZATION_LENGTH) {
      return { ok: false, status: 401 };
    }
    const matched = await matchRuntimeBearerForHandle(db, handle, authorization.slice(7), platformSecret);
    if (!matched) return { ok: false, status: 401 };
    const machine = await getRunningUserMachineForBearer(db, handle, matched.ownedMachineId);
    if (machine) return { ok: true, clerkUserId: machine.clerkUserId };
    // Hosted runtimes that predate user_machines; an owned computer is only ever itself.
    const container = matched.ownedMachineId ? undefined : await getContainer(db, handle);
    if (container?.status === 'running' && container.clerkUserId) return { ok: true, clerkUserId: container.clerkUserId };
    return { ok: false, status: 403 };
  };
}

export interface NotificationRelayRouteOptions {
  db: Kysely<PushDevicesDatabase>;
  expo: Pick<ExpoPushClient, 'send'>;
  guard: RelayCallerGuard;
  now?: () => Date;
}

type Env = { Variables: { relayHandle: string; relayOwner: string } };
type Limited = { retryAfterSeconds: number } | null;

const invalid = (c: Context) => c.json({ error: 'invalid_request' }, 400);
const unavailable = (c: Context) => c.json({ error: 'unavailable' }, 503);
const CALLER_ERRORS = { 401: 'unauthorized', 403: 'forbidden', 503: 'unavailable' } as const;

function failure(c: Context, operation: string, error: unknown) {
  // Error names only: messages can carry SQL, tokens or identities.
  logEvent('ERROR', 'push_relay.request_failed', { operation, errorName: errorNameOf(error) });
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
 * Counts one relay call against the computer's minute and hour windows for
 * `action`. Each window length has its own scope, because a minute and an
 * hour window can start at the same moment.
 */
async function consumeRelayRate(db: Kysely<PushDevicesDatabase>, action: 'push' | 'dismiss', handle: string,
  now: Date): Promise<Limited> {
  const windows = [
    { scope: `${action}:${handle}:minute`, limit: RELAY_SENDS_PER_MINUTE, windowMs: MINUTE_MS },
    { scope: `${action}:${handle}`, limit: RELAY_SENDS_PER_HOUR, windowMs: HOUR_MS },
  ];
  for (const window of windows) {
    if (await consumePushRateWindow(db, { ...window, now })) continue;
    const windowEnd = (Math.floor(now.getTime() / window.windowMs) + 1) * window.windowMs;
    return { retryAfterSeconds: Math.max(1, Math.ceil((windowEnd - now.getTime()) / 1000)) };
  }
  return null;
}

function rateLimited(c: Context, limited: { retryAfterSeconds: number }) {
  c.header('Retry-After', String(limited.retryAfterSeconds));
  return c.json({ error: 'rate_limited' }, 429);
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

/**
 * `unmatched` lists the hashes no account holds or removed in the last 31 days,
 * so the computer sends to them directly. A barred phone (spec 652 AC-21) is
 * neither reached nor unmatched. `contract` tells the computer this list is
 * safe for direct sends.
 */
function relayResult(phones: readonly string[], matched: ReadonlySet<string>, barred: ReadonlySet<string>,
  accepted: number): RelayResult {
  return { contract: RELAY_CONTRACT, accepted, unmatched: phones.filter((hash) => !matched.has(hash) && !barred.has(hash)) };
}

/**
 * `POST /internal/containers/:handle/notifications/{push,dismiss}` (spec 652
 * C3). A computer relays an attention push or a dismissal to the phones it
 * lists by identity hash; the platform reaches only the computer owner's
 * active Expo devices among them, once per phone and event. Mount before
 * session routing so these paths never reach a computer.
 */
export function registerNotificationRelayRoutes(app: Hono<any>, options: NotificationRelayRouteOptions): void {
  const now = options.now ?? (() => new Date());
  const { db, expo } = options;
  const routes = new Hono<Env>();

  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  });

  routes.use('*', async (c, next) => {
    const handle = MatrixComputerHandleSchema.safeParse(c.req.param('handle'));
    if (!handle.success) return invalid(c);
    let caller: RelayCaller;
    try {
      caller = await options.guard(handle.data, c.req.header('authorization'));
    } catch (error: unknown) {
      return failure(c, 'guard', error);
    }
    if (!caller.ok) return c.json({ error: CALLER_ERRORS[caller.status] }, caller.status);
    c.set('relayHandle', handle.data);
    c.set('relayOwner', caller.clerkUserId);
    await next();
  });

  routes.post('/push', bodyLimit({ maxSize: RELAY_BODY_LIMIT, onError: invalid }), async (c) => {
    const handle = c.get('relayHandle');
    const clerkUserId = c.get('relayOwner');
    try {
      const json = await readJson(c);
      const parsed = json.ok ? RelayPushBodySchema.safeParse(json.value) : undefined;
      if (!parsed?.success) return invalid(c);
      const body = parsed.data;
      const at = now();
      const limited = await consumeRelayRate(db, 'push', handle, at);
      if (limited) return rateLimited(c, limited);
      const phones = unique(body.phones);
      // An expired event reaches nobody, relayed or direct.
      if (Date.parse(body.expiresAt) <= at.getTime()) {
        return c.json({ contract: RELAY_CONTRACT, accepted: 0, unmatched: [] } satisfies RelayResult, 202);
      }

      // Read before anything is sent, so a failure here leaves no relayed push behind the 503.
      const barred = await phonesBarredFromDirectSend(db, clerkUserId, phones);
      // Committed before Expo is called: a concurrent or repeated call for this event finds these rows.
      const queued = await queueRelaySends(db, { clerkUserId, handle, eventId: body.eventId, hashes: phones, now: at });
      const fresh = queued.flatMap((send) => (send.sendId ? [{ ...send, sendId: send.sendId }] : []));
      let unsent = false;
      let deviceRateLimited = false;
      if (fresh.length) {
        const outcomes = await expo.send(fresh.map((send) => buildRelayPushMessage(body, { handle, token: send.token, now: at })));
        unsent = outcomes.some((outcome) => outcome.status === 'unsent');
        deviceRateLimited = outcomes.some(isRetryableExpoError);
        try {
          await settleRelaySends(db, {
            sends: fresh.map((send, index) => ({ sendId: send.sendId, deviceId: send.deviceId,
              outcome: outcomes[index] ?? { status: 'unknown' as const } })),
            sentAt: at, now: now(),
          });
        } catch (error: unknown) {
          // Expo already has the messages: rows left queued are never resent, and get no receipt check.
          logEvent('ERROR', 'push_relay.settle_failed', { errorName: errorNameOf(error) });
        }
      }
      // Nothing reached Expo for some phone: the computer retries, then sends directly.
      if (unsent) return unavailable(c);
      // Expo asked to slow down for some phone: the computer waits and retries the event. Its send was
      // dropped, so only that phone is sent again; phones Expo accepted keep theirs and get nothing more.
      if (deviceRateLimited) return rateLimited(c, { retryAfterSeconds: EXPO_RATE_LIMIT_RETRY_SECONDS });
      return c.json(relayResult(phones, new Set(queued.map((send) => send.identityHash)), barred, queued.length), 202);
    } catch (error: unknown) {
      return failure(c, 'push', error);
    }
  });

  routes.post('/dismiss', bodyLimit({ maxSize: RELAY_BODY_LIMIT, onError: invalid }), async (c) => {
    const handle = c.get('relayHandle');
    const clerkUserId = c.get('relayOwner');
    try {
      const json = await readJson(c);
      const parsed = json.ok ? RelayDismissBodySchema.safeParse(json.value) : undefined;
      if (!parsed?.success) return invalid(c);
      const at = now();
      const limited = await consumeRelayRate(db, 'dismiss', handle, at);
      if (limited) return rateLimited(c, limited);
      const phones = unique(parsed.data.phones);
      const body = { ...parsed.data, eventIds: unique(parsed.data.eventIds) };
      const barred = await phonesBarredFromDirectSend(db, clerkUserId, phones);
      const devices = await matchRelayDevices(db, clerkUserId, phones);
      const jobs = devices.flatMap((device) =>
        buildRelayDismissMessages(body, { handle, token: device.token }).map((message) => ({ device, message })));
      const outcomes = jobs.length ? await expo.send(jobs.map((job) => job.message)) : [];
      const gone = unique(jobs.filter((_, index) => {
        const outcome = outcomes[index];
        return outcome !== undefined && isDeviceNotRegistered(outcome);
      }).map((job) => job.device.deviceId));
      try {
        await disableUnregisteredDevices(db, gone, at, now());
      } catch (error: unknown) {
        logEvent('ERROR', 'push_relay.disable_failed', { errorName: errorNameOf(error) });
      }
      if (outcomes.some((outcome) => outcome.status === 'unsent')) return unavailable(c);
      // Dismissals keep no sends: the computer dismisses again after the wait.
      if (outcomes.some(isRetryableExpoError)) return rateLimited(c, { retryAfterSeconds: EXPO_RATE_LIMIT_RETRY_SECONDS });
      return c.json(relayResult(phones, new Set(devices.map((device) => device.identityHash)), barred, devices.length), 202);
    } catch (error: unknown) {
      return failure(c, 'dismiss', error);
    }
  });

  app.route(NOTIFICATION_RELAY_PATH, routes);
}
