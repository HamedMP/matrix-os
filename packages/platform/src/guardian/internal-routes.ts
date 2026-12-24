import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Dispatcher } from 'undici';
import type { z } from 'zod/v4';
import type { PlatformDB } from '../db.js';
import { getActiveUserMachineByClerkId } from '../database/user-machines.js';
import { getLatestJourneyEvent } from '../database/onboarding.js';
import {
  getGuardianState,
  insertGuardianIncident,
  listActiveGuardianUsers,
  listGuardianIncidentsAfter,
  listGuardianStallRules,
  markGuardianMessageDelivered,
  reserveGuardianMessage,
  setGuardianMuted,
} from '../database/onboarding-guardian.js';
import { AccountDeletionAdmissionError } from '../account-deletion/admission.js';
import type { JourneyLoader } from '../journey-loader.js';
import type { SubstrateRegistry } from '../substrates/registry.js';
import { timingSafeTokenEquals } from '../platform-token.js';
import {
  GuardianEmptyQuerySchema,
  GuardianIncidentsQuerySchema,
  GuardianMessageRequestSchema,
  GuardianMuteRequestSchema,
  GuardianUsersQuerySchema,
  IncidentSummarySchema,
  type GuardianMessageStatus,
} from './schemas.js';
import { deliverGuardianMessageToVps, resolveGuardianRuntimeRoute } from './vps-delivery.js';
import { errorNameOf, logEvent } from '../structured-log.js';

const INCIDENT_BODY_LIMIT = 4 * 1024;
const MUTE_BODY_LIMIT = 1024;
const CENTRAL_BODY_LIMIT = 16 * 1024;
const MIN_SERVICE_TOKEN_LENGTH = 32;
const USER_JOURNEY_CONCURRENCY = 8;
const HOUR_MS = 3_600_000;
const INCIDENT_MAX_FUTURE_SKEW_MS = 5 * 60_000;
const INCIDENT_MAX_AGE_MS = 24 * HOUR_MS;

export interface GuardianInternalRoutesOptions {
  db: PlatformDB;
  /** Central Guardian credential. Central routes answer 503 when absent or shorter than 32 characters. */
  serviceToken: string | undefined;
  /** Signs platform -> VPS deliveries. */
  platformSecret: string;
  /** Runtime bearer check for a handle: the hosted per-handle token or a live owned machine's. VPS routes answer 503 when absent. */
  verifyInternalToken?: (handle: string, token: string | undefined) => boolean | Promise<boolean>;
  /** Owner of a handle, so a gateway can only report for its own owner. VPS routes answer 503 when absent. */
  resolveHandleOwner?: (handle: string) => Promise<string | null>;
  /** The same journey reader `/api/journey` uses (createJourneyLoader), so both derive one phase. */
  loadJourneyState: JourneyLoader;
  /** Reaches VPS and metal runtimes; the same registry the session proxy uses. */
  substrates: Pick<SubstrateRegistry, 'resolveUpstream'>;
  fetchImpl?: typeof fetch;
  vpsDispatcher?: Dispatcher;
  now?: () => Date;
}

type VpsCaller = { handle: string; owner: string };

function bearer(c: Context): string | undefined {
  const header = c.req.header('authorization');
  return header?.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : undefined;
}

function logFailure(route: string, err: unknown, caller?: { owner?: string; handle?: string }): void {
  logEvent('ERROR', 'guardian.route_failed', {
    route, clerkUserId: caller?.owner, handle: caller?.handle, errorName: errorNameOf(err),
  });
}

async function readJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T> | null> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

function readQuery<T extends z.ZodType>(c: Context, schema: T): z.infer<T> | null {
  const parsed = schema.safeParse(c.req.query());
  return parsed.success ? parsed.data : null;
}

/** `${clerkUserId}:${ruleId}:${errorClass}:${YYYY-MM-DDTHH}` (UTC hour). */
export function incidentDedupKey(input: { clerkUserId: string; ruleId: string; errorClass: string; at: Date }): string {
  return `${input.clerkUserId}:${input.ruleId}:${input.errorClass}:${input.at.toISOString().slice(0, 13)}`;
}

async function mapConcurrent<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function createGuardianInternalRoutes(options: GuardianInternalRoutesOptions) {
  const app = new Hono();
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const serviceToken = options.serviceToken && options.serviceToken.length >= MIN_SERVICE_TOKEN_LENGTH
    ? options.serviceToken : undefined;
  const loadJourneyState = options.loadJourneyState;

  app.use('/internal/guardian/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  /** Authenticates a gateway by its runtime token and resolves the handle's owner. */
  async function authVps(c: Context): Promise<VpsCaller | Response> {
    if (!options.verifyInternalToken || !options.resolveHandleOwner) {
      return c.json({ error: 'Service unavailable' }, 503);
    }
    const handle = c.req.header('x-matrix-handle');
    if (!handle || !await options.verifyInternalToken(handle, bearer(c))) return c.json({ error: 'Unauthorized' }, 401);
    const owner = await options.resolveHandleOwner(handle);
    if (!owner) return c.json({ error: 'Forbidden' }, 403);
    return { handle, owner };
  }

  /** The body must name the authenticated handle and its owner. */
  function bindBody(c: Context, caller: VpsCaller, body: { handle: string; clerkUserId: string }): Response | null {
    if (body.handle !== caller.handle) return c.json({ error: 'Invalid request' }, 422);
    if (body.clerkUserId !== caller.owner) return c.json({ error: 'Forbidden' }, 403);
    return null;
  }

  function authCentral(c: Context): Response | null {
    if (!serviceToken) return c.json({ error: 'Service unavailable' }, 503);
    if (!timingSafeTokenEquals(bearer(c), serviceToken)) return c.json({ error: 'Unauthorized' }, 401);
    return null;
  }

  // ---- VPS-facing ----

  app.post('/internal/guardian/incidents', bodyLimit({ maxSize: INCIDENT_BODY_LIMIT }), async (c) => {
    let who: VpsCaller | undefined;
    try {
      const caller = await authVps(c);
      if (caller instanceof Response) return caller;
      who = caller;
      const summary = await readJson(c, IncidentSummarySchema);
      if (!summary) return c.json({ error: 'Invalid request' }, 422);
      const denied = bindBody(c, caller, summary);
      if (denied) return denied;

      const serverNow = now();
      const state = await getGuardianState(db, summary.clerkUserId);
      if (!state || state.windowEndsAt <= serverNow.toISOString()) {
        return c.json({ status: 'inactive', windowEndsAt: state?.windowEndsAt ?? null });
      }
      // The VPS clock is not trusted: a time far ahead or too old for its queue is replaced by server time.
      const reported = Date.parse(summary.at);
      const at = reported > serverNow.getTime() + INCIDENT_MAX_FUTURE_SKEW_MS
        || reported < serverNow.getTime() - INCIDENT_MAX_AGE_MS ? serverNow : new Date(reported);
      const status = await insertGuardianIncident(db, {
        clerkUserId: summary.clerkUserId,
        handle: summary.handle,
        source: 'vps',
        ruleId: summary.ruleId,
        errorClass: summary.errorClass,
        phase: summary.phase,
        payload: {
          service: summary.service, action: summary.action, count: summary.count,
          fingerprint: summary.fingerprint, at: at.toISOString(),
        },
        dedupKey: incidentDedupKey({ ...summary, at }),
        receivedAt: serverNow,
      });
      return c.json({ status, windowEndsAt: state.windowEndsAt });
    } catch (err: unknown) {
      if (err instanceof AccountDeletionAdmissionError) return c.json({ status: 'inactive', windowEndsAt: null });
      logFailure('incident', err, who);
      return c.json({ error: 'Service unavailable' }, 503);
    }
  });

  app.post('/internal/guardian/mute', bodyLimit({ maxSize: MUTE_BODY_LIMIT }), async (c) => {
    let who: VpsCaller | undefined;
    try {
      const caller = await authVps(c);
      if (caller instanceof Response) return caller;
      who = caller;
      const body = await readJson(c, GuardianMuteRequestSchema);
      if (!body) return c.json({ error: 'Invalid request' }, 422);
      const denied = bindBody(c, caller, body);
      if (denied) return denied;
      if (!await setGuardianMuted(db, body.clerkUserId, body.muted)) return c.json({ error: 'Not found' }, 404);
      return c.json({ muted: body.muted });
    } catch (err: unknown) {
      logFailure('mute', err, who);
      return c.json({ error: 'Service unavailable' }, 503);
    }
  });

  app.get('/internal/guardian/window', async (c) => {
    let who: VpsCaller | undefined;
    try {
      const caller = await authVps(c);
      if (caller instanceof Response) return caller;
      who = caller;
      if (!readQuery(c, GuardianEmptyQuerySchema)) return c.json({ error: 'Invalid request' }, 422);
      const state = await getGuardianState(db, caller.owner);
      return c.json({ windowEndsAt: state?.windowEndsAt ?? null });
    } catch (err: unknown) {
      logFailure('window', err, who);
      return c.json({ error: 'Service unavailable' }, 503);
    }
  });

  // ---- Central-facing ----

  app.get('/internal/guardian/users', async (c) => {
    const denied = authCentral(c);
    if (denied) return denied;
    const query = readQuery(c, GuardianUsersQuerySchema);
    if (!query) return c.json({ error: 'Invalid request' }, 422);
    try {
      const page = await listActiveGuardianUsers(db, now(), query.limit ?? 500, query.cursor ?? null);
      const users = await mapConcurrent(page.items, USER_JOURNEY_CONCURRENCY, async (state) => {
        // loadJourney records a phase change first, so the latest event marks when the current phase began.
        const journey = await loadJourneyState(state.clerkUserId);
        const latest = await getLatestJourneyEvent(db, state.clerkUserId);
        // Signup stores no handle; the owner's active computer supplies it once one exists.
        const machine = await getActiveUserMachineByClerkId(db, state.clerkUserId);
        return {
          clerkUserId: state.clerkUserId,
          handle: machine?.handle ?? state.handle,
          journey,
          phaseEnteredAt: latest?.at ?? state.phaseEnteredAt,
          stalledSince: state.stalledSince,
          muted: state.muted,
          messagesToday: state.messagesToday,
          firstChatOkAt: state.firstChatOkAt,
          windowEndsAt: state.windowEndsAt,
        };
      });
      return c.json({ users, nextCursor: page.nextCursor });
    } catch (err: unknown) {
      logFailure('users', err);
      return c.json({ error: 'Service unavailable' }, 503);
    }
  });

  app.get('/internal/guardian/stall-rules', async (c) => {
    const denied = authCentral(c);
    if (denied) return denied;
    if (!readQuery(c, GuardianEmptyQuerySchema)) return c.json({ error: 'Invalid request' }, 422);
    try {
      return c.json({ rules: await listGuardianStallRules(db) });
    } catch (err: unknown) {
      logFailure('stall-rules', err);
      return c.json({ error: 'Service unavailable' }, 503);
    }
  });

  app.get('/internal/guardian/incidents', async (c) => {
    const denied = authCentral(c);
    if (denied) return denied;
    const query = readQuery(c, GuardianIncidentsQuerySchema);
    if (!query) return c.json({ error: 'Invalid request' }, 422);
    try {
      const page = await listGuardianIncidentsAfter(db, query.after ?? null, query.limit ?? 200);
      return c.json({ incidents: page.items, nextCursor: page.nextCursor });
    } catch (err: unknown) {
      logFailure('incidents', err);
      return c.json({ error: 'Service unavailable' }, 503);
    }
  });

  app.post('/internal/guardian/messages', bodyLimit({ maxSize: CENTRAL_BODY_LIMIT }), async (c) => {
    const denied = authCentral(c);
    if (denied) return denied;
    let owner: string | undefined;
    try {
      const body = await readJson(c, GuardianMessageRequestSchema);
      if (!body) return c.json({ error: 'Invalid request' }, 422);
      owner = body.clerkUserId;
      const status = await sendGuardianMessage(body);
      return c.json({ status });
    } catch (err: unknown) {
      logFailure('message', err, { owner });
      return c.json({ error: 'Service unavailable' }, 503);
    }
  });

  /**
   * Routes first, then reserves, then delivers. A surface other than the one
   * central asked for, or a runtime that cannot be reached or is asleep, is
   * answered without spending a daily slot. Once
   * reserved, a refusal or failed delivery still counts, so a flaky runtime
   * cannot raise the daily limit; a failed delivery answers
   * `vps_delivery_failed`, which central must not retry.
   */
  async function sendGuardianMessage(input: z.infer<typeof GuardianMessageRequestSchema>): Promise<GuardianMessageStatus> {
    const machine = await getActiveUserMachineByClerkId(db, input.clerkUserId);
    const route = resolveGuardianRuntimeRoute(machine, options.substrates);
    // Central gated automatic send on a surface it derived from the journey
    // phase; never deliver on a different one (e.g. plan_required with an old
    // VPS still running). Checked before reserving, so no slot is spent.
    const routedSurface = route.kind === 'none' ? 'pre_vps' : 'vps';
    if (routedSurface !== input.surface) return 'surface_mismatch';
    if (route.kind === 'asleep') return 'vps_asleep';
    if (route.kind === 'unreachable') return 'vps_unreachable';
    const reserved = await reserveGuardianMessage(db, {
      clerkUserId: input.clerkUserId, incidentId: input.incidentId, surface: routedSurface,
      text: input.text, now: now(),
    });
    if (!reserved.ok) return reserved.reason;
    if (route.kind === 'none' || !machine) return 'stored';
    const result = await deliverGuardianMessageToVps({
      machine, clerkUserId: input.clerkUserId, upstream: route.upstream, platformSecret: options.platformSecret,
      message: { id: reserved.id, incidentId: input.incidentId, text: input.text },
      fetchImpl: options.fetchImpl, dispatcher: options.vpsDispatcher,
    });
    if (result === 'refused') return 'vps_refused';
    // The slot is spent: a retry with this incidentId could only be a duplicate.
    if (result === 'asleep' || result === 'unreachable') return 'vps_delivery_failed';
    await markGuardianMessageDelivered(db, reserved.id, now());
    return 'delivered';
  }

  return app;
}
