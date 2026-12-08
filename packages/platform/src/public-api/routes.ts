import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  APP_OS_OPERATIONS, appOsFailure, type AppOsCallName, type AppOsCallReply, type AppOsErrorCode, type AppOsOperation,
} from '@matrix-os/contracts/app-os';
import {
  API_TOKEN_AUDIENCE, API_TOKEN_ISSUER, ApiAccessClaimsSchema, PUBLIC_API_BINDINGS, isPublicApiOperationName, isTokenGrantableScope,
  type PublicApiOperationName, type StudioV2Flag,
} from '@matrix-os/contracts/public-api';
import { appOsScopeSatisfied, type AppOsScope } from '@matrix-os/contracts/app-os';
import { jwtVerify } from 'jose';
import { sql } from 'kysely';
import { ensureApiTokenSchema } from '../api-tokens/repository.js';
import type { ClerkAuth } from '../clerk-auth.js';
import type { PlatformDB } from '../db.js';
import { getActiveUserMachineByHandle, getPlatformUserByHandle } from '../db.js';
import { buildPlatformVerificationToken, timingSafeTokenEquals } from '../platform-token.js';
import { resolveAppDomainIdentity, type AppDomainIdentity } from '../session-routing-identity.js';
import { getOwnerComputer, listOwnerComputersPage } from './computers.js';
import { platformOperationHandlerFor } from './operation-handlers.js';
import type { PlatformFeatureGate } from './feature-gate.js';
import { buildPlatformOpenApi } from './openapi.js';
import { VIEW_KILL_LIST } from '../views/kill-list.js';

export const PLATFORM_PUBLIC_API_BODY_LIMIT = 16 * 1024;
const HANDLE = /^[a-z0-9][a-z0-9-]{0,62}$/;

const STATUS: Record<AppOsErrorCode, 400 | 403 | 404 | 409 | 413 | 429 | 503> = {
  invalid_request: 400, undeclared: 403, approval_required: 403, denied: 403, not_found: 404,
  conflict: 409, too_large: 413, busy: 429, unavailable: 503,
};

function failure(c: Context, code: Exclude<AppOsErrorCode, 'approval_required'>) {
  c.header('Cache-Control', 'no-store');
  return c.json(appOsFailure(code), STATUS[code]);
}

/** `computers`: the runtime slots a computer-limited token may see; null for owners and all-computer tokens. */
type PlatformCall = (userId: string, input: unknown, flags: Readonly<Record<StudioV2Flag, boolean>>, computers: readonly string[] | null) => Promise<AppOsCallReply>;

export interface PlatformPublicApiDeps {
  db: PlatformDB;
  clerkAuth?: ClerkAuth;
  platformJwtSecret: string;
  platformSecret: string;
  legacyContainerRoutingEnabled: boolean;
  gate: PlatformFeatureGate;
  logRouteError: (route: string, err: unknown) => void;
  resolveIdentity?: typeof resolveAppDomainIdentity;
  /** tokens.list / tokens.revoke (the same repository and revocation push as /api/tokens). Absent: unavailable. */
  apiTokens?: {
    list(owner: string): Promise<unknown[]>;
    revoke(owner: string, tokenId: string): Promise<"revoked" | "not_found">;
  };
}

/**
 * Platform half of the public API (spec 2773 A2, F1): `POST /api/v1/<op>` for
 * `target: "platform"` operations, the public OpenAPI document, and the
 * internal flag snapshot a computer's `featureGate` reads.
 */
export function createPlatformPublicApiRoutes(deps: PlatformPublicApiDeps): Hono {
  const routes = new Hono();
  const resolveIdentity = deps.resolveIdentity ?? resolveAppDomainIdentity;

  const handlers: Partial<Record<PublicApiOperationName, PlatformCall>> = {
    'computers.list': async (userId, input, _flags, computers) => {
      const parsed = APP_OS_OPERATIONS['computers.list'].input.parse(input);
      return { ok: true, result: await listOwnerComputersPage(deps.db, userId, { ...parsed, slots: computers }) };
    },
    'computers.get': async (userId, input, _flags, computers) => {
      const { computer } = APP_OS_OPERATIONS['computers.get'].input.parse(input);
      const found = await getOwnerComputer(deps.db, userId, computer, computers);
      return found ? { ok: true, result: found } : appOsFailure('not_found');
    },
    // Admin tokens can list and revoke (spec 2773 22.2); none can create a token.
    'tokens.list': async (userId) => {
      if (!deps.apiTokens) return appOsFailure('unavailable');
      return { ok: true, result: { items: await deps.apiTokens.list(userId) } };
    },
    'tokens.revoke': async (userId, input) => {
      if (!deps.apiTokens) return appOsFailure('unavailable');
      const { tokenId } = APP_OS_OPERATIONS['tokens.revoke'].input.parse(input);
      const result = await deps.apiTokens.revoke(userId, tokenId);
      return result === 'not_found' ? appOsFailure('not_found') : { ok: true, result: { id: tokenId, revoked: true } };
    },
  };

  /**
   * A `matrix-os-api` access JWT (spec 2773 K3): the owner it acts for, if it
   * holds the operation's scope, the operation is granted to tokens, and the
   * token is still live. Anything else is not a token caller.
   */
  async function tokenOwner(c: Context, name: PublicApiOperationName): Promise<{ owner: string; computers: readonly string[] | null } | 'denied' | null> {
    const bearer = c.req.header('authorization')?.match(/^Bearer (\S+)$/)?.[1];
    if (!bearer || bearer.split('.').length !== 3 || !deps.platformJwtSecret || deps.platformJwtSecret.length < 32) return null;
    let claims;
    try {
      const { payload } = await jwtVerify(bearer, new TextEncoder().encode(deps.platformJwtSecret), {
        issuer: API_TOKEN_ISSUER, audience: API_TOKEN_AUDIENCE, algorithms: ['HS256'], clockTolerance: 30,
      });
      const parsed = ApiAccessClaimsSchema.safeParse(payload);
      if (!parsed.success) return null;
      claims = parsed.data;
    } catch (err: unknown) {
      if (err instanceof Error && /^ERR_J(WT|WS|OSE)/.test((err as Error & { code?: string }).code ?? '')) return null;
      throw err;
    }
    const operation = APP_OS_OPERATIONS[name] as AppOsOperation;
    const binding = (PUBLIC_API_BINDINGS as Record<string, { grantableTo: readonly string[] }>)[name];
    const scope = operation.scope as AppOsScope | null;
    if (!scope || binding?.grantableTo.includes('token') !== true || !isTokenGrantableScope(scope)
      || !appOsScopeSatisfied(claims.scp as AppOsScope[], scope)) return 'denied';
    await ensureApiTokenSchema(deps.db);
    const live = await sql<{ id: string }>`
      SELECT id FROM api_tokens WHERE id = ${claims.tid} AND owner_clerk_id = ${claims.sub} AND revoked_at IS NULL AND expires_at > now()
    `.execute(deps.db.executor);
    return live.rows.length > 0 ? { owner: claims.sub, computers: claims.cmp } : 'denied';
  }

  async function identify(c: Context): Promise<AppDomainIdentity | null | 'error'> {
    try {
      return await resolveIdentity({
        authHeader: c.req.header('authorization'), cookieHeader: c.req.header('cookie'),
        clerkAuth: deps.clerkAuth, db: deps.db, platformJwtSecret: deps.platformJwtSecret,
        allowUnroutedClerkIdentity: true, clerkPrincipalOnly: true,
        legacyContainerRoutingEnabled: deps.legacyContainerRoutingEnabled, runtimeSlot: 'primary',
      });
    } catch (err: unknown) {
      deps.logRouteError('/api/v1 auth', err);
      return 'error';
    }
  }

  // Schema only, readable without a session (spec 2773 Security).
  routes.get('/api/v1/platform/openapi.json', (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(buildPlatformOpenApi());
  });

  // Gateway operations on the app domain fall through to session routing, which forwards them to the computer.
  routes.post('/api/v1/:operation', async (c, next) => {
    const name = c.req.param('operation');
    if (!isPublicApiOperationName(name) || (APP_OS_OPERATIONS[name] as AppOsOperation).target !== 'platform') return next();
    let response: Response | undefined;
    const refused = await platformBodyLimit(c, async () => { response = await platformCall(c, name); });
    return response ?? refused ?? failure(c, 'unavailable');
  });
  const platformBodyLimit = bodyLimit({ maxSize: PLATFORM_PUBLIC_API_BODY_LIMIT, onError: (c) => failure(c, 'too_large') });

  const platformCall = async (c: Context, name: PublicApiOperationName): Promise<Response> => {
    const domain = platformOperationHandlerFor(name as AppOsCallName);
    const handler: PlatformCall | undefined = handlers[name]
      ?? (domain ? (userId, input, flags) => domain({ clerkUserId: userId, flags }, input) : undefined);
    if (!handler) return failure(c, 'unavailable');
    let owner: string;
    let computers: readonly string[] | null = null;
    try {
      const fromToken = await tokenOwner(c, name);
      if (fromToken === 'denied') return failure(c, 'denied');
      if (fromToken) { owner = fromToken.owner; computers = fromToken.computers; }
      else {
        const identity = await identify(c);
        if (identity === 'error') return failure(c, 'unavailable');
        if (!identity) {
          c.header('Cache-Control', 'no-store');
          return c.json(appOsFailure('denied'), 401);
        }
        owner = identity.userId;
      }
    } catch (err: unknown) {
      deps.logRouteError('/api/v1 token', err);
      return failure(c, 'unavailable');
    }
    const flags = await deps.gate.resolved(owner);
    if (!flags.studio_v2_api) return failure(c, 'unavailable');
    let body: unknown = {};
    try {
      const text = await c.req.text();
      if (text.length > 0) body = JSON.parse(text);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'BodyLimitError') return failure(c, 'too_large');
      if (!(err instanceof SyntaxError)) deps.logRouteError('/api/v1 body', err);
      return failure(c, 'invalid_request');
    }
    const operation = APP_OS_OPERATIONS[name] as AppOsOperation;
    if (operation.kind !== 'call') return failure(c, 'invalid_request');
    const input = operation.input.safeParse(body);
    if (!input.success) return failure(c, 'invalid_request');
    try {
      const reply = await handler(owner, input.data, flags, computers);
      if (!reply.ok) {
        c.header('Cache-Control', 'no-store');
        return c.json(reply, STATUS[reply.error.code]);
      }
      const projected = operation.output.safeParse(reply.result);
      if (!projected.success) {
        deps.logRouteError(`/api/v1/${name} projection`, new Error('result does not match its contract'));
        return failure(c, 'unavailable');
      }
      c.header('Cache-Control', 'no-store');
      return c.json({ ok: true, result: projected.data });
    } catch (err: unknown) {
      deps.logRouteError(`/api/v1/${name}`, err);
      return failure(c, 'unavailable');
    }
  };

  // A computer's featureGate reads its owner's raw flag values (spec 2773 F1).
  routes.get('/internal/containers/:handle/feature-flags', async (c) => {
    c.header('Cache-Control', 'no-store');
    const handle = c.req.param('handle');
    if (!HANDLE.test(handle)) return c.json({ error: 'Invalid handle' }, 400);
    if (!deps.platformSecret) return c.json({ error: 'Unavailable' }, 503);
    const auth = c.req.header('authorization');
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (!timingSafeTokenEquals(token, buildPlatformVerificationToken(handle, deps.platformSecret))) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    try {
      const owner = (await getActiveUserMachineByHandle(deps.db, handle))?.clerkUserId
        ?? (await getPlatformUserByHandle(deps.db, handle))?.clerkId;
      if (!owner) return c.json({ flags: {} });
      return c.json({ flags: await deps.gate.rawValues(owner) });
    } catch (err: unknown) {
      deps.logRouteError('/internal/containers/:handle/feature-flags', err);
      return c.json({ error: 'Unavailable' }, 503);
    }
  });

  // Views Matrix refuses to launch (spec 2773 B6); the same machine proof as feature-flags.
  routes.get('/internal/containers/:handle/view-kill-list', (c) => {
    c.header('Cache-Control', 'no-store');
    const handle = c.req.param('handle');
    if (!HANDLE.test(handle)) return c.json({ error: 'Invalid handle' }, 400);
    if (!deps.platformSecret) return c.json({ error: 'Unavailable' }, 503);
    const auth = c.req.header('authorization');
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (!timingSafeTokenEquals(token, buildPlatformVerificationToken(handle, deps.platformSecret))) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    return c.json(VIEW_KILL_LIST);
  });

  return routes;
}
