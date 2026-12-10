import type { ApiAccessKeys } from './access-keys.js';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  API_TOKEN_ID_PATTERN, ApiTokenExchangeRequestSchema, CreateApiTokenRequestSchema, PlatformTokenActivityQuerySchema,
} from '@matrix-os/contracts/public-api';
import { apiAccessBearer } from './access-keys.js';
import { listPlatformTokenActivity } from '../public-api/external-action-log.js';
import type { ClerkAuth } from '../clerk-auth.js';
import type { PlatformDB } from '../db.js';
import { resolveAppDomainIdentity } from '../session-routing-identity.js';
import type { PlatformFeatureGate } from '../public-api/feature-gate.js';
import { issueApiAccessJwt } from './exchange.js';
import { createApiTokenRepository, TokenLimitError } from './repository.js';
import { isWellFormedTokenSecret } from './secret.js';
import { createBoundedRateLimiter, runtimeSelectionSourceKey } from '../request-admission.js';

/** Exchanges per source address per minute, ahead of the per-token budget (well-formed fake secrets are cheap to make). */
const EXCHANGES_PER_SOURCE_PER_MINUTE = 60;

export const TOKEN_ROUTE_BODY_LIMIT = 8 * 1024;
const EXCHANGES_PER_MINUTE = 30;
const MAX_EXCHANGE_BUCKETS = 10_000;

const fail = (c: Context, status: 400 | 401 | 403 | 404 | 413 | 429 | 503, error: string) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ error }, status);
};

export interface ApiTokenRouteDeps {
  db: PlatformDB;
  clerkAuth?: ClerkAuth;
  platformJwtSecret: string;
  apiAccessKeys: ApiAccessKeys | null;
  legacyContainerRoutingEnabled: boolean;
  gate: PlatformFeatureGate;
  logRouteError: (route: string, err: unknown) => void;
  resolveIdentity?: typeof resolveAppDomainIdentity;
  now?: () => number;
  /** The edge secret that makes forwarded client addresses trustworthy. */
  edgeSecret?: string;
  /**
   * Local dev build only: the owner to act as when there is no Clerk. Honoured only with
   * MATRIX_AUTH_ALLOW_INSECURE_DEV=1 outside production (see devTokenOwner).
   */
  devOwner?: string;
}

/** The dev-build owner, or undefined. Never set in production, whatever the env says. */
export function devTokenOwner(env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (env.NODE_ENV === 'production' || env.MATRIX_AUTH_ALLOW_INSECURE_DEV !== '1') return undefined;
  const owner = env.MATRIX_PLATFORM_DEV_OWNER?.trim();
  return owner && /^[A-Za-z0-9_-]{1,64}$/.test(owner) ? owner : undefined;
}

/**
 * `/api/tokens` (spec 2773 K1-K4). Only an interactive owner session creates,
 * lists or revokes; a token can never reach these (an `mtx_` secret is not a
 * session). `POST /api/tokens/exchange` takes the secret in the body, never a
 * URL, and answers a 5-minute access JWT.
 */
export function createApiTokenRoutes(deps: ApiTokenRouteDeps): Hono {
  const routes = new Hono();
  const repository = createApiTokenRepository(deps.db);
  const resolveIdentity = deps.resolveIdentity ?? resolveAppDomainIdentity;
  const now = deps.now ?? Date.now;
  /** Exchange attempts per token hash prefix, LRU-capped. */
  const exchanges = new Map<string, { since: number; count: number }>();
  const sourceLimiter = createBoundedRateLimiter(EXCHANGES_PER_SOURCE_PER_MINUTE);
  const limit = bodyLimit({ maxSize: TOKEN_ROUTE_BODY_LIMIT, onError: (c) => fail(c, 413, 'Too large') });

  async function owner(c: Context): Promise<string | Response> {
    if (!deps.platformJwtSecret && !deps.clerkAuth) return fail(c, 503, 'Unavailable');
    // A token never manages tokens (K3), whatever a session verifier would make of it.
    const bearer = c.req.header('authorization');
    if (apiAccessBearer(bearer) || /^Bearer\s+mtx_/i.test(bearer ?? '')) return fail(c, 401, 'Unauthorized');
    if (deps.devOwner && !c.req.header('authorization')) {
      if (!(await deps.gate.resolved(deps.devOwner)).studio_v2_api) return fail(c, 503, 'Unavailable');
      return deps.devOwner;
    }
    try {
      const identity = await resolveIdentity({
        authHeader: c.req.header('authorization'), cookieHeader: c.req.header('cookie'), clerkAuth: deps.clerkAuth, db: deps.db,
        platformJwtSecret: deps.platformJwtSecret, allowUnroutedClerkIdentity: true, clerkPrincipalOnly: true,
        legacyContainerRoutingEnabled: deps.legacyContainerRoutingEnabled, runtimeSlot: 'primary',
      });
      if (!identity) return fail(c, 401, 'Unauthorized');
      if (!(await deps.gate.resolved(identity.userId)).studio_v2_api) return fail(c, 503, 'Unavailable');
      return identity.userId;
    } catch (err: unknown) {
      deps.logRouteError('/api/tokens auth', err);
      return fail(c, 503, 'Unavailable');
    }
  }

  routes.get('/api/tokens', async (c) => {
    const who = await owner(c);
    if (typeof who !== 'string') return who;
    try {
      c.header('Cache-Control', 'no-store');
      return c.json({ items: await repository.list(who) });
    } catch (err: unknown) {
      deps.logRouteError('/api/tokens list', err);
      return fail(c, 503, 'Unavailable');
    }
  });

  // Owner-session activity source for Settings, alongside each computer's tokens.activity.
  routes.get('/api/tokens/activity', async (c) => {
    const who = await owner(c);
    if (typeof who !== 'string') return who;
    const params = c.req.query();
    // Desktop includes its computer selector on API calls. Activity is account-wide.
    delete params.runtime;
    const query = PlatformTokenActivityQuerySchema.safeParse(params);
    if (!query.success) return fail(c, 400, 'Invalid request');
    c.header('Cache-Control', 'no-store');
    try {
      return c.json(await listPlatformTokenActivity(deps.db, who, query.data));
    } catch (error: unknown) {
      deps.logRouteError('/api/tokens/activity', error);
      return fail(c, 503, 'Unavailable');
    }
  });

  routes.post('/api/tokens', limit, async (c) => {
    const who = await owner(c);
    if (typeof who !== 'string') return who;
    let body: unknown;
    try { body = await c.req.json(); }
    catch (err: unknown) {
      if (err instanceof Error && err.name === 'BodyLimitError') return fail(c, 413, 'Too large');
      return fail(c, 400, 'Invalid request');
    }
    const parsed = CreateApiTokenRequestSchema.safeParse(body);
    if (!parsed.success) return fail(c, 400, 'Invalid request');
    try {
      const created = await repository.create(who, parsed.data, 'settings');
      c.header('Cache-Control', 'no-store');
      return c.json(created, 201);
    } catch (err: unknown) {
      if (err instanceof TokenLimitError) return fail(c, 429, err.limit === 'active' ? 'Too many active tokens' : 'Too many new tokens today');
      deps.logRouteError('/api/tokens create', err);
      return fail(c, 503, 'Unavailable');
    }
  });

  routes.delete('/api/tokens/:id', limit, async (c) => {
    const who = await owner(c);
    if (typeof who !== 'string') return who;
    const id = c.req.param('id');
    if (!API_TOKEN_ID_PATTERN.test(id)) return fail(c, 400, 'Invalid request');
    try {
      const result = await repository.revoke(who, id, 'owner');
      if (result === 'not_found') return fail(c, 404, 'Not found');
      c.header('Cache-Control', 'no-store');
      return c.json({ id, revoked: true });
    } catch (err: unknown) {
      deps.logRouteError('/api/tokens revoke', err);
      return fail(c, 503, 'Unavailable');
    }
  });

  routes.post('/api/tokens/exchange', limit, async (c) => {
    if (!sourceLimiter.check(runtimeSelectionSourceKey(c, deps.edgeSecret))) {
      c.header('Retry-After', '60');
      return fail(c, 429, 'Too many requests');
    }
    let body: unknown;
    try { body = await c.req.json(); }
    catch (err: unknown) {
      if (err instanceof Error && err.name === 'BodyLimitError') return fail(c, 413, 'Too large');
      return fail(c, 400, 'Invalid request');
    }
    const parsed = ApiTokenExchangeRequestSchema.safeParse(body);
    if (!parsed.success || !isWellFormedTokenSecret(parsed.data.token)) return fail(c, 401, 'Unauthorized');
    if (!deps.apiAccessKeys) return fail(c, 503, 'Unavailable');
    const bucketKey = parsed.data.token.slice(-12);
    const at = now();
    const bucket = exchanges.get(bucketKey);
    const current = bucket && at - bucket.since < 60_000 ? bucket : { since: at, count: 0 };
    current.count += 1;
    exchanges.delete(bucketKey);
    exchanges.set(bucketKey, current);
    if (exchanges.size > MAX_EXCHANGE_BUCKETS) exchanges.delete(exchanges.keys().next().value!);
    if (current.count > EXCHANGES_PER_MINUTE) {
      c.header('Retry-After', '60');
      return fail(c, 429, 'Too many requests');
    }
    try {
      const token = await repository.useSecret(parsed.data.token);
      if (!token) return fail(c, 401, 'Unauthorized');
      if (!(await deps.gate.resolved(token.owner)).studio_v2_api) return fail(c, 503, 'Unavailable');
      const issued = await issueApiAccessJwt({ keys: deps.apiAccessKeys, owner: token.owner, token });
      // The token ends within the verifier's clock tolerance: nothing safe to issue.
      if (!issued) return fail(c, 401, 'Unauthorized');
      c.header('Cache-Control', 'no-store');
      return c.json(issued);
    } catch (err: unknown) {
      deps.logRouteError('/api/tokens/exchange', err);
      return fail(c, 503, 'Unavailable');
    }
  });

  return routes;
}
