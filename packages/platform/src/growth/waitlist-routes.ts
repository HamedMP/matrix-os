import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  FreeCapacityQuerySchema,
  GROWTH_ERROR_MESSAGES,
  WAITLIST_MAX_ENTRIES_PER_REGION,
  WaitlistJoinRequestSchema,
  WaitlistLeaveQuerySchema,
  type FreeCapacity,
  type GrowthErrorCode,
  type WaitlistEntry,
} from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { applyNoStoreResponseHeaders } from '../proxy-headers.js';
import { createBoundedRateLimiter } from '../request-admission.js';
import { AccountDeletionAdmissionError } from '../account-deletion/admission.js';
import { emailHmac, type GrowthConfig } from './config.js';
import { GrowthUnavailable, type VerifiedEmailReader } from './clerk-email.js';
import { readRegionOccupancy } from './capacity-port.js';
import type { GrowthGates } from './flags.js';
import { getFreeRegion } from './regions-repository.js';
import { getOwnerHold } from './holds-repository.js';
import { projectHoldView } from './hold-view.js';
import {
  countWaitlistEntries, joinWaitlist, leaveWaitlist, listActiveEntries, regionEta, waitingPosition, type WaitlistEntryRecord,
} from './waitlist-repository.js';

/**
 * Free-plan capacity and waitlist routes (spec 2793 §8, R-WL-1..4; Figma 81.1).
 * Clerk session auth; joining needs a verified primary email; 2 KiB body limit
 * on every mutation (DELETE included); 10 requests a minute per owner.
 */

export type GrowthTelemetryEvent =
  | 'matrix_waitlist_joined' | 'matrix_waitlist_invited' | 'matrix_waitlist_claimed' | 'matrix_waitlist_hold_expired';

export interface GrowthTelemetry {
  capture(event: GrowthTelemetryEvent, distinctId: string, properties: Record<string, string | number | boolean>): void;
}

export interface WaitlistRouteDeps {
  db: PlatformDB;
  config: GrowthConfig;
  env?: NodeJS.ProcessEnv;
  retryDefaultSeed?: () => void;
  gates: GrowthGates;
  resolveUserId: (c: Context) => Promise<string | null>;
  emails?: VerifiedEmailReader;
  telemetry?: GrowthTelemetry;
  maxProvisionAttempts?: number;
  now?: () => Date;
}

const MUTATION_BODY_LIMIT = 2 * 1024;
const PER_OWNER_PER_MINUTE = 10;

export function growthError(c: Context, status: 400 | 401 | 403 | 404 | 409 | 410 | 429 | 503, code: GrowthErrorCode): Response {
  return c.json({ error: GROWTH_ERROR_MESSAGES[code], code }, status);
}

export function createWaitlistRoutes(deps: WaitlistRouteDeps): Hono {
  const app = new Hono();
  app.use('/api/growth/*', async (c, next) => {
    await next();
    if (c.req.method === 'GET') applyNoStoreResponseHeaders(c.res.headers);
  });
  const now = deps.now ?? (() => new Date());
  const limiter = createBoundedRateLimiter(PER_OWNER_PER_MINUTE);
  const limit = bodyLimit({ maxSize: MUTATION_BODY_LIMIT, onError: (c) => growthError(c, 400, 'invalid_request') });

  async function owner(c: Context): Promise<string | Response> {
    const userId = await deps.resolveUserId(c);
    if (!userId) return growthError(c, 401, 'unauthorized');
    if (!await deps.gates.enabled('waitlist', userId)) return growthError(c, 503, 'unavailable');
    if (!limiter.check(userId)) return growthError(c, 429, 'rate_limited');
    return userId;
  }

  async function verifiedEmail(userId: string): Promise<string | null> {
    if (!deps.emails) throw new GrowthUnavailable();
    return deps.emails.read(userId);
  }

  async function toEntry(entry: WaitlistEntryRecord, at: Date): Promise<WaitlistEntry | null> {
    const region = await getFreeRegion(deps.db, entry.regionId);
    if (!region) return null;
    const eta = await regionEta(deps.db, entry.regionId, at);
    const position = entry.status === 'waiting' ? await waitingPosition(deps.db, entry.regionId, entry.seq) : undefined;
    const storedHold = entry.status === 'invited' || entry.status === 'expired' || entry.status === 'claimed'
      ? await getOwnerHold(deps.db, { clerkUserId: entry.clerkUserId, regionId: entry.regionId, at, maxProvisionAttempts: deps.maxProvisionAttempts })
      : null;
    const viewRegion = { id: region.id, label: region.label };
    const hold = storedHold ? await projectHoldView({
      db: deps.db, gates: deps.gates, clerkUserId: entry.clerkUserId, hold: storedHold, region: viewRegion, at,
      sleepAfterMinutes: deps.config.sleepAfterMinutes,
    }) : null;
    return {
      id: entry.id, region: viewRegion, useCase: entry.useCase, status: hold?.state === 'expired' ? 'expired' : entry.status,
      ...(position ? { position } : {}), eta, joinedAt: entry.createdAt,
      ...(hold ? { hold } : {}),
    };
  }

  function missingRegion(c: Context, id: string, joining = false) {
    if (id !== deps.config.defaultRegion.id) {
      return joining ? growthError(c, 400, 'invalid_request') : growthError(c, 404, 'not_found');
    }
    deps.retryDefaultSeed?.();
    return growthError(c, 503, 'capacity_unavailable');
  }

  function handleFailure(c: Context, error: unknown): Response {
    if (error instanceof GrowthUnavailable) return growthError(c, 503, 'unavailable');
    if (error instanceof AccountDeletionAdmissionError) return growthError(c, 409, 'forbidden');
    console.error('[growth] waitlist route failed', error instanceof Error ? error.name : 'unknown');
    return growthError(c, 503, 'capacity_unavailable');
  }

  app.get('/api/growth/free-capacity', async (c) => {
    const userId = await owner(c);
    if (userId instanceof Response) return userId;
    const query = FreeCapacityQuerySchema.safeParse({ ...(c.req.query('region') ? { region: c.req.query('region') } : {}) });
    if (!query.success) return growthError(c, 400, 'invalid_request');
    const regionId = query.data.region ?? deps.config.defaultRegion.id;
    try {
      const at = now();
      const occupancy = await readRegionOccupancy(deps.db, {
        regionId, at, ...(deps.maxProvisionAttempts ? { maxProvisionAttempts: deps.maxProvisionAttempts } : {}),
      });
      if (!occupancy) return missingRegion(c, regionId);
      // The email is shown only on the waitlist card, so an open region skips the Clerk read.
      const [{ active, waiting }, eta, accountEmail] = await Promise.all([
        countWaitlistEntries(deps.db, regionId), regionEta(deps.db, regionId, at),
        occupancy.state === 'open' ? Promise.resolve(null) : verifiedEmail(userId),
      ]);
      const body: FreeCapacity = {
        region: { id: occupancy.region.id, label: occupancy.region.label },
        state: occupancy.state,
        ...(occupancy.state === 'open' ? {} : { wouldBePosition: waiting + 1 }),
        eta,
        waitlistFull: active >= WAITLIST_MAX_ENTRIES_PER_REGION,
        accountEmail,
        computedAt: at.toISOString(),
      };
      return c.json(body);
    } catch (error: unknown) {
      return handleFailure(c, error);
    }
  });

  app.post('/api/growth/waitlist', limit, async (c) => {
    const userId = await owner(c);
    if (userId instanceof Response) return userId;
    let raw: unknown;
    try { raw = await c.req.json(); } catch (error: unknown) {
      void error;
      return growthError(c, 400, 'invalid_request');
    }
    const parsed = WaitlistJoinRequestSchema.safeParse(raw);
    if (!parsed.success) return growthError(c, 400, 'invalid_request');
    try {
      // Clerk is read before any transaction (no external call inside one).
      const email = await verifiedEmail(userId);
      if (!email) return growthError(c, 403, 'email_unverified');
      const region = await getFreeRegion(deps.db, parsed.data.region);
      if (!region) return missingRegion(c, parsed.data.region, true);
      const at = now();
      const result = await joinWaitlist(deps.db, {
        regionId: region.id, clerkUserId: userId, emailHmac: emailHmac(deps.config.emailHmacKey, email),
        useCase: parsed.data.useCase, now: at, env: deps.env, maxProvisionAttempts: deps.maxProvisionAttempts,
      });
      if (result.kind === 'waitlist_full') return growthError(c, 409, 'waitlist_full');
      if (result.kind === 'claim_pending') {
        c.header('Retry-After', String(result.retryAfterSeconds));
        return growthError(c, 409, 'hold_claim_pending');
      }
      const entry = await toEntry(result.entry, at);
      if (!entry) return growthError(c, 503, 'unavailable');
      if (result.kind === 'joined') {
        deps.telemetry?.capture('matrix_waitlist_joined', userId, {
          region: region.id, use_case: parsed.data.useCase, position: entry.position ?? 0,
        });
      }
      return c.json(entry, result.kind === 'joined' ? 201 : 200);
    } catch (error: unknown) {
      return handleFailure(c, error);
    }
  });

  app.get('/api/growth/waitlist/me', async (c) => {
    const userId = await owner(c);
    if (userId instanceof Response) return userId;
    try {
      const at = now();
      const records = await listActiveEntries(deps.db, userId, at, deps.maxProvisionAttempts);
      const entries = (await Promise.all(records.map((record) => toEntry(record, at))))
        .filter((entry): entry is WaitlistEntry => entry !== null);
      return c.json({ entries });
    } catch (error: unknown) {
      return handleFailure(c, error);
    }
  });

  app.delete('/api/growth/waitlist/me', limit, async (c) => {
    const userId = await owner(c);
    if (userId instanceof Response) return userId;
    const query = WaitlistLeaveQuerySchema.safeParse({ region: c.req.query('region') });
    if (!query.success) return growthError(c, 400, 'invalid_request');
    try {
      const left = await leaveWaitlist(deps.db, { clerkUserId: userId, regionId: query.data.region, now: now() });
      return left ? c.body(null, 204) : growthError(c, 404, 'not_found');
    } catch (error: unknown) {
      return handleFailure(c, error);
    }
  });

  return app;
}
