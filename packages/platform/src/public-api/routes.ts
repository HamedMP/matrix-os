import { missionWorkerBrokerRoutes } from "./mission-worker-broker.js";
import { placementRoutes } from './placement-routes.js';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  APP_OS_OPERATIONS, appOsFailure, type AppOsCallName, type AppOsCallReply, type AppOsErrorCode, type AppOsOperation,
} from '@matrix-os/contracts/app-os';
import {
  API_TOKEN_AUDIENCE, API_TOKEN_ISSUER, ApiAccessClaimsSchema, PUBLIC_API_BINDINGS, isPublicApiOperationName,
  isStudioUiOperation, isTokenGrantableScope, studioUiResponseSchema,
  type PublicApiOperationName, type StudioUiSelection, type StudioV2Flag,
} from '@matrix-os/contracts/public-api';
import { appOsScopeSatisfied, type AppOsScope } from '@matrix-os/contracts/app-os';
import {
  apiAccessBearer, exportApiVerificationKey, isApiAccessTokenLive, verifyPlatformApiAccessJwt, type ApiAccessKeys,
} from '../api-tokens/access-keys.js';
import { platformExternalAction } from './external-action-log.js';
import type { ClerkAuth } from '../clerk-auth.js';
import type { PlatformDB } from '../db.js';
import { getActiveUserMachineByHandle, getPlatformUserByHandle, getUserMachine } from '../db.js';
import { matchRuntimeBearerForHandle } from '../runtime-auth.js';
import { resolveAppDomainIdentity, type AppDomainIdentity } from '../session-routing-identity.js';
import { getOwnerComputer, listOwnerComputersPage } from './computers.js';
import { platformOperationHandlerFor } from './operation-handlers.js';
import type { PlatformFeatureGate } from './feature-gate.js';
import { buildPlatformOpenApi } from './openapi.js';
import { VIEW_KILL_LIST } from '../views/kill-list.js';

export const PLATFORM_PUBLIC_API_BODY_LIMIT = 16 * 1024;
const HANDLE = /^[a-z0-9][a-z0-9-]{0,62}$/;
/**
 * Owner-only writes that a cookie alone must not authorize from another site: computer management and the owner's
 * Studio state (layout, attention shelves; WS-15 on a19f8df91a). A cookie needs the app origin and a same-origin
 * fetch; the owner's Desktop session bearer is unaffected; API tokens are refused.
 */
const OWNER_COOKIE_ORIGIN_GATED_OPERATIONS: ReadonlySet<string> = new Set([
  'computers.update', 'computers.remove', 'computers.identity.set', 'computers.identity.named.set', 'computers.identity.theme.set',
  'studio.ui.patch', 'studio.ui.undo', 'studio.ui.reset',
  'studio.attention.set', 'studio.attention.undo',
]);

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
  appOrigin?: string;
  computerHealth?: ReturnType<typeof import('./computer-health.js').createComputerHealthReader>;
  ownedSlotActions?: import('../owned-machines/runtime.js').OwnedMachinesRuntime['slotActions'];
  db: PlatformDB;
  clerkAuth?: ClerkAuth;
  platformJwtSecret: string;
  apiAccessKeys: ApiAccessKeys | null;
  workerChannel?: Omit<import('../substrates/runtime-host-channel.js').RuntimeHostChannelOptions, 'platformSecret'>;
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
  const apiPublicKey = exportApiVerificationKey(deps.apiAccessKeys);

  const handlers: Partial<Record<PublicApiOperationName, PlatformCall>> = {
    'computers.health': async (owner, input, _flags, slots) => deps.computerHealth
      ? deps.computerHealth(owner, APP_OS_OPERATIONS['computers.health'].input.parse(input).runtimeSlot, slots) : appOsFailure('unavailable'),
    'computers.update': async (owner, input) => deps.ownedSlotActions
      ? deps.ownedSlotActions(owner, APP_OS_OPERATIONS['computers.update'].input.parse(input)) : appOsFailure('unavailable'),
    'computers.remove': async (owner, input) => deps.ownedSlotActions
      ? deps.ownedSlotActions(owner, APP_OS_OPERATIONS['computers.remove'].input.parse(input)) : appOsFailure('unavailable'),
    'computers.list': async (userId, input, _flags, computers) => {
      const parsed = APP_OS_OPERATIONS['computers.list'].input.parse(input);
      return { ok: true, result: await listOwnerComputersPage(deps.db, userId, { ...parsed, slots: computers }) };
    },
    'computers.get': async (userId, input, _flags, computers) => {
      const { computer, includeShareBaseUrl } = APP_OS_OPERATIONS['computers.get'].input.parse(input);
      const found = await getOwnerComputer(deps.db, userId, computer, computers);
      if (!found) return appOsFailure('not_found');
      if (includeShareBaseUrl && deps.appOrigin && URL.canParse(deps.appOrigin)) {
        const base = new URL(deps.appOrigin);
        if (base.protocol === 'https:') {
          const shareBaseUrl = new URL(`/shared/chat/${found.handle}/${found.runtimeSlot}/`, base.origin).href;
          return { ok: true, result: { ...found, shareBaseUrl } };
        }
      }
      return { ok: true, result: found };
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

  async function identify(c: Context, allowCookie = true): Promise<AppDomainIdentity | null | 'error'> {
    try {
      return await resolveIdentity({
        authHeader: c.req.header('authorization'), cookieHeader: allowCookie ? c.req.header('cookie') : undefined,
        clerkAuth: deps.clerkAuth, db: deps.db, platformJwtSecret: deps.platformJwtSecret,
        allowUnroutedClerkIdentity: true, clerkPrincipalOnly: true,
        legacyContainerRoutingEnabled: deps.legacyContainerRoutingEnabled, runtimeSlot: 'primary',
      });
    } catch (err: unknown) {
      deps.logRouteError('/api/v1 auth', err);
      return 'error';
    }
  }

  routes.route('/', placementRoutes(deps, identify));
  routes.route('/', missionWorkerBrokerRoutes(deps));

  // Schema only, readable without a session (spec 2773 Security).
  routes.get('/api/v1/platform/openapi.json', (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(buildPlatformOpenApi());
  });

  const platformBodyLimit = bodyLimit({ maxSize: PLATFORM_PUBLIC_API_BODY_LIMIT, onError: (c) => failure(c, 'too_large') });

  async function runOperation(
    c: Context, name: PublicApiOperationName, owner: string, computers: readonly string[] | null,
    audit?: ReturnType<typeof platformExternalAction>,
  ): Promise<AppOsCallReply> {
    const domain = platformOperationHandlerFor(name as AppOsCallName);
    const handler: PlatformCall | undefined = handlers[name]
      ?? (domain ? (userId, input, flags) => domain({ clerkUserId: userId, flags }, input) : undefined);
    if (!handler) return appOsFailure('unavailable');
    const flags = await deps.gate.resolved(owner);
    if (!flags.studio_v2_api) return appOsFailure('unavailable');

    let body: unknown = {};
    try {
      const refused = await platformBodyLimit(c, async () => {
        const text = await c.req.text();
        if (text.length > 0) body = JSON.parse(text);
      });
      if (refused) return appOsFailure('too_large');
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'BodyLimitError') return appOsFailure('too_large');
      if (!(err instanceof SyntaxError)) deps.logRouteError('/api/v1 body', err);
      return appOsFailure('invalid_request');
    }
    const operation = APP_OS_OPERATIONS[name] as AppOsOperation;
    if (operation.kind !== 'call') return appOsFailure('invalid_request');
    const input = operation.input.safeParse(body);
    if (!input.success) return appOsFailure('invalid_request');
    if (audit && (name === 'mcp.servers.list' || name === 'mcp.servers.retry') &&
      (input.data as { includeDiagnostics?: boolean }).includeDiagnostics) return appOsFailure('denied');

    // Keep targets to validated identifiers. Other inputs can contain user content.
    const target = name === 'computers.get' ? `computer=${APP_OS_OPERATIONS['computers.get'].input.parse(input.data).computer}`
      : name === 'tokens.revoke' ? `tokenId=${APP_OS_OPERATIONS['tokens.revoke'].input.parse(input.data).tokenId}` : '';
    await audit?.start(target);

    const reply = await handler(owner, input.data, flags, computers);
    if (!reply.ok) return reply;
    const output = isStudioUiOperation(name) ? studioUiResponseSchema(input.data as StudioUiSelection) : operation.output;
    const projected = output.safeParse(reply.result);
    if (projected.success) return { ok: true, result: projected.data };
    deps.logRouteError(`/api/v1/${name} projection`, new Error('result does not match its contract'));
    return appOsFailure('unavailable');
  }

  // Gateway operations on the app domain fall through to session routing.
  routes.post('/api/v1/:operation', async (c, next) => {
    const name = c.req.param('operation');
    if (!isPublicApiOperationName(name)) {
      c.header('Cache-Control', 'no-store');
      return c.json({ ok: false, error: { code: 'operation_unknown', message: 'This operation is not supported by this platform' } }, 404);
    }
    if ((APP_OS_OPERATIONS[name] as AppOsOperation).target !== 'platform') return next();
    c.header('Cache-Control', 'no-store');
    const bearer = apiAccessBearer(c.req.header('authorization'));
    // Owner-only writes that a cookie alone must not authorize from another site: the app origin and fetch site gate them.
    const managesSlot = OWNER_COOKIE_ORIGIN_GATED_OPERATIONS.has(name);
    let allowCookie = true;
    if (managesSlot) {
      allowCookie = Boolean(deps.appOrigin) && c.req.header('origin') === deps.appOrigin
        && (c.req.header('sec-fetch-site') ?? 'same-origin') === 'same-origin';
      if (bearer || (!c.req.header('authorization') && !allowCookie)) return failure(c, 'denied');
    }
    const claims = bearer ? await verifyPlatformApiAccessJwt(bearer, deps.apiAccessKeys) : null;
    const identity = bearer ? null : await identify(c, allowCookie);
    if (identity === 'error') return failure(c, 'unavailable');
    const owner = claims?.sub ?? identity?.userId;
    if (!owner) return c.json(appOsFailure('denied'), 401);

    const audit = claims ? platformExternalAction(deps.db, claims, name) : undefined;
    let reply: AppOsCallReply;
    try {
      const scope = (APP_OS_OPERATIONS[name] as AppOsOperation).scope as AppOsScope | null;
      const allowed = !claims || Boolean(scope && (PUBLIC_API_BINDINGS[name].grantableTo as readonly string[]).includes('token')
        && isTokenGrantableScope(scope) && appOsScopeSatisfied(claims.scp as AppOsScope[], scope)
        && await isApiAccessTokenLive(deps.db, claims));
      reply = allowed ? await runOperation(c, name, owner, claims?.cmp ?? null, audit) : appOsFailure('denied');
    } catch (err: unknown) {
      deps.logRouteError(`/api/v1/${name}`, err);
      reply = appOsFailure('unavailable');
    }

    const code = reply.ok ? null : reply.error.code;
    const outcome = reply.ok ? 'ok' : code === 'denied' ? 'denied' : 'error';
    await audit?.finish(outcome, code).catch((err: unknown) => deps.logRouteError('/api/v1 audit', err));
    return c.json(reply, code ? STATUS[code] : 200);
  });

  // Authenticated host config: owner flag values and the current API verification key.
  routes.get('/internal/containers/:handle/feature-flags', async (c) => {
    c.header('Cache-Control', 'no-store');
    const handle = c.req.param('handle');
    if (!HANDLE.test(handle)) return c.json({ error: 'Invalid handle' }, 400);
    if (!deps.platformSecret) return c.json({ error: 'Unavailable' }, 503);
    const auth = c.req.header('authorization');
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    try {
      const proof = await matchRuntimeBearerForHandle(deps.db, handle, token, deps.platformSecret);
      if (!proof) return c.json({ error: 'Unauthorized' }, 401);
      const owner = proof.ownedMachineId
        ? (await getUserMachine(deps.db, proof.ownedMachineId))?.clerkUserId
        : (await getActiveUserMachineByHandle(deps.db, handle))?.clerkUserId
          ?? (await getPlatformUserByHandle(deps.db, handle))?.clerkId;
      return c.json({ flags: owner ? await deps.gate.rawValues(owner) : {}, MATRIX_API_PUBLIC_KEY: apiPublicKey });
    } catch (err: unknown) {
      deps.logRouteError('/internal/containers/:handle/feature-flags', err);
      return c.json({ error: 'Unavailable' }, 503);
    }
  });

  // Views Matrix refuses to launch (spec 2773 B6); the same machine proof as feature-flags.
  routes.get('/internal/containers/:handle/view-kill-list', async (c) => {
    c.header('Cache-Control', 'no-store');
    const handle = c.req.param('handle');
    if (!HANDLE.test(handle)) return c.json({ error: 'Invalid handle' }, 400);
    if (!deps.platformSecret) return c.json({ error: 'Unavailable' }, 503);
    const auth = c.req.header('authorization');
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    try {
      const proof = await matchRuntimeBearerForHandle(deps.db, handle, token, deps.platformSecret);
      if (!proof) return c.json({ error: 'Unauthorized' }, 401);
      return c.json(VIEW_KILL_LIST);
    } catch (error: unknown) {
      deps.logRouteError('/internal/containers/:handle/view-kill-list', error);
      return c.json({ error: 'Unavailable' }, 503);
    }
  });

  return routes;
}
