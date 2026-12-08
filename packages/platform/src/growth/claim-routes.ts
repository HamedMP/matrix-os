import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod/v4';
import { ClaimTokenSchema, HoldClaimRequestSchema, type HoldClaimResponse } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { createBoundedRateLimiter } from '../request-admission.js';
import { timingSafeTokenEquals } from '../platform-token.js';
import type { GrowthGates } from './flags.js';
import { projectHoldView } from './hold-view.js';
import { claimHold, getHoldByToken, inviteNext, MAX_INVITES_PER_ACTION } from './holds-repository.js';
import { getFreeRegion } from './regions-repository.js';
import { growthError, type GrowthTelemetry } from './waitlist-routes.js';

/**
 * Hold claim routes (spec 2793 §8, R-WL-5..7; Figma 81.2). The claim token is
 * hashed and compared in constant time; the hold's owner must be the caller.
 * Claiming is not optimistic: the response is the truth, then the client
 * starts the existing free provisioning (no payment step).
 */
export interface ClaimRouteDeps {
  db: PlatformDB;
  gates: GrowthGates;
  resolveUserId: (c: Context) => Promise<string | null>;
  telemetry?: GrowthTelemetry;
  operatorSecret?: string;
  maxRuntimes?: number;
  maxProvisionAttempts?: number;
  sleepAfterMinutes?: number;
  now?: () => Date;
}

const CLAIM_BODY_LIMIT = 1024;
const OPERATOR_BODY_LIMIT = 4 * 1024;
const MIN_OPERATOR_SECRET_LENGTH = 16;
const InviteNextBodySchema = z.strictObject({ count: z.number().int().min(1).max(MAX_INVITES_PER_ACTION) });
const RegionParamSchema = z.string().regex(/^[a-z]{2}-[a-z0-9-]{1,30}$/);
export const CLAIM_PATH = '/api/growth/waitlist/claim';

export function captureClaimArrival(now: () => Date = () => new Date()) {
  return createMiddleware<{ Variables: { growthClaimArrival: Date } }>((c, next) => {
    if (!c.get('growthClaimArrival')) c.set('growthClaimArrival', now());
    return next();
  });
}

export function createClaimRoutes(deps: ClaimRouteDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  const limiter = createBoundedRateLimiter(10);

  async function owner(c: Context): Promise<string | Response> {
    const userId = await deps.resolveUserId(c);
    if (!userId) return growthError(c, 401, 'unauthorized');
    if (!await deps.gates.enabled('waitlist', userId)) return growthError(c, 503, 'unavailable');
    if (!limiter.check(userId)) return growthError(c, 429, 'rate_limited');
    return userId;
  }

  app.get('/api/growth/waitlist/claim/:token', async (c) => {
    const userId = await owner(c);
    if (userId instanceof Response) return userId;
    const token = ClaimTokenSchema.safeParse(c.req.param('token'));
    if (!token.success) return growthError(c, 404, 'not_found');
    try {
      const at = now();
      const hold = await getHoldByToken(deps.db, token.data, at, deps.maxProvisionAttempts);
      if (!hold) return growthError(c, 404, 'not_found');
      if (hold.clerkUserId !== userId) return growthError(c, 403, 'forbidden');
      const region = await getFreeRegion(deps.db, hold.regionId);
      const view = await projectHoldView({
        db: deps.db, gates: deps.gates, clerkUserId: userId, hold, at, sleepAfterMinutes: deps.sleepAfterMinutes,
        region: { id: hold.regionId, label: region?.label ?? hold.regionId },
      });
      return c.json(view);
    } catch (error: unknown) {
      console.error('[growth] hold read failed', error instanceof Error ? error.name : 'unknown');
      return growthError(c, 503, 'unavailable');
    }
  });

  app.post(CLAIM_PATH, captureClaimArrival(now), bodyLimit({ maxSize: CLAIM_BODY_LIMIT, onError: (c) => growthError(c, 400, 'invalid_request') }), async (c) => {
    const userId = await owner(c);
    if (userId instanceof Response) return userId;
    let raw: unknown;
    try { raw = await c.req.json(); } catch (error: unknown) {
      void error;
      return growthError(c, 400, 'invalid_request');
    }
    const parsed = HoldClaimRequestSchema.safeParse(raw);
    if (!parsed.success) return growthError(c, 400, 'invalid_request');
    try {
      const at = c.get('growthClaimArrival');
      let target: { holdId: string } | { regionId: string };
      if ('token' in parsed.data) {
        const hold = await getHoldByToken(deps.db, parsed.data.token, at, deps.maxProvisionAttempts);
        if (!hold) return growthError(c, 404, 'not_found');
        if (hold.clerkUserId !== userId) return growthError(c, 403, 'forbidden');
        target = { holdId: hold.holdId };
      } else {
        target = { regionId: parsed.data.region };
      }
      const result = await claimHold(deps.db, { clerkUserId: userId, at, maxProvisionAttempts: deps.maxProvisionAttempts, ...target });
      if (result.kind === 'not_found') return growthError(c, 404, 'not_found');
      if (result.kind === 'used') return growthError(c, 409, 'hold_used');
      if (result.kind === 'expired') return growthError(c, 410, 'hold_expired');
      if (result.kind === 'claimed') {
        deps.telemetry?.capture('matrix_waitlist_claimed', userId, { region: result.regionId });
      }
      const body: HoldClaimResponse = { state: 'claimed', region: result.regionId, next: 'provision_free' };
      return c.json(body);
    } catch (error: unknown) {
      console.error('[growth] claim failed', error instanceof Error ? error.name : 'unknown');
      return growthError(c, 503, 'unavailable');
    }
  });

  // Operator invite, until the 81.3 staff page (A6, WS-11 staff auth) lands.
  app.post('/internal/growth/regions/:region/invite-next',
    bodyLimit({ maxSize: OPERATOR_BODY_LIMIT, onError: (c) => growthError(c, 400, 'invalid_request') }), async (c) => {
      const secret = deps.operatorSecret ?? '';
      if (secret.length < MIN_OPERATOR_SECRET_LENGTH) return growthError(c, 503, 'unavailable');
      const authorization = c.req.header('authorization');
      const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
      if (!timingSafeTokenEquals(token, secret)) return growthError(c, 401, 'unauthorized');
      if (!await deps.gates.enabled('waitlist', 'matrix-platform')) return growthError(c, 503, 'unavailable');
      const region = RegionParamSchema.safeParse(c.req.param('region'));
      let raw: unknown;
      try { raw = await c.req.json(); } catch (error: unknown) {
        void error;
        return growthError(c, 400, 'invalid_request');
      }
      const body = InviteNextBodySchema.safeParse(raw);
      if (!region.success || !body.success) return growthError(c, 400, 'invalid_request');
      try {
        const result = await inviteNext(deps.db, {
          regionId: region.data, count: body.data.count, at: now(), invitedBy: 'growth-operator', maxRuntimes: deps.maxRuntimes,
          isOwnerEligible: (ownerId) => deps.gates.enabled('waitlist', ownerId),
          ...(deps.maxProvisionAttempts ? { maxProvisionAttempts: deps.maxProvisionAttempts } : {}),
        });
        if (result.kind === 'region_missing') return growthError(c, 404, 'not_found');
        for (const hold of result.holds) {
          deps.telemetry?.capture('matrix_waitlist_invited', hold.clerkUserId, { region: region.data, source: 'operator' });
        }
        return c.json({ invited: result.holds.length });
      } catch (error: unknown) {
        console.error('[growth] invite failed', error instanceof Error ? error.name : 'unknown');
        return growthError(c, 503, 'unavailable');
      }
    });

  return app;
}
