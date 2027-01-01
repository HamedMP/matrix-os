import { createBoundedRateLimiter, runtimeSelectionSourceKey } from './request-admission.js';
import { EDGE_SECRET_HEADER } from './session-routing-proxy.js';
import {
  loadPilotCohortPolicy,
  MatrixComputerListSchema,
  OWNED_MACHINE_HEARTBEAT_FRESH_MS,
  MatrixComputerSchema,
  OwnedMachineDisplayNameSchema,
  RuntimeSelectionRequestSchema,
  RuntimeSelectionResponseSchema,
  type MatrixComputer,
  type MatrixComputerAvailability,
  type MatrixComputerVersionLabel,
} from '@matrix-os/contracts';
import { Hono, type Context } from 'hono';
import { z } from 'zod/v4';
import { bodyLimit } from 'hono/body-limit';

import type { ClerkAuth } from './clerk-auth.js';
import {
  getAccessibleRunningUserMachineByClerkId,
  type PlatformDB,
} from './db.js';
import {
  listUserRuntimeComputersByClerkId,
  type UserRuntimeComputerRecord,
} from './computer-repository.js';
import { createDeviceAppGrants } from './device-app-grants.js';
import { isPreviewMachine } from './customer-vps-preview.js';
import { appOrigin } from './origins.js';
import {
  resolveAppDomainIdentity,
  resolveSyncBearerIdentity,
  type AppDomainIdentity,
} from './session-routing-identity.js';
import { getTrustedSessionRouteHost } from './session-routing-websocket.js';
import { issueSyncJwt } from './sync-jwt.js';
import { isAppDomainHost, isCodeDomainHost } from './ws-upgrade.js';

const COMPUTER_LIST_LIMIT = 20;
/** Spec 2707: owned computers are opt-in so released clients keep their strict list. */
const ComputerListQuerySchema = z.object({ include: z.literal('owned').optional() });
const COMPUTER_QUERY_LIMIT = COMPUTER_LIST_LIMIT + 1;
const COMPUTER_CAPABILITIES = ['matrixComputerInventoryV1'] as const;
const RUNTIME_SELECTION_BODY_LIMIT = 1024;
const RUNTIME_SELECTION_EXPIRY_SKEW_SECONDS = 60;
const RUNTIME_SELECTION_SOURCE_RATE_MAX = 60;
const RUNTIME_SELECTION_PRINCIPAL_RATE_MAX = 30;
const RELEASE_DATE_PATTERN = /^(?:v|matrix-os-host-)(\d{4}\.\d{2}\.\d{2})(?:$|-)/;


function computerAvailability(status: string): MatrixComputerAvailability {
  if (status === 'running') return 'available';
  if (status === 'provisioning' || status === 'recovering' || status === 'resizing') return 'starting';
  return 'unavailable';
}

function computerVersionLabel(imageVersion: string | null): MatrixComputerVersionLabel {
  if (imageVersion === 'stable' || imageVersion === 'dev' || imageVersion === 'canary' || imageVersion === 'beta') {
    return imageVersion;
  }
  const releaseDate = imageVersion?.match(RELEASE_DATE_PATTERN)?.[1];
  return releaseDate ? `v${releaseDate}` as MatrixComputerVersionLabel : 'Version pending';
}

function ownedComputerAvailability(machine: UserRuntimeComputerRecord, now: number): MatrixComputerAvailability {
  if (machine.status === 'enrolling') return 'starting';
  const seen = machine.lastSeenAt ? Date.parse(machine.lastSeenAt) : Number.NaN;
  const online = machine.status === 'running' && Boolean(machine.privateAddress)
    && Number.isFinite(seen) && now - seen <= OWNED_MACHINE_HEARTBEAT_FRESH_MS;
  return online ? 'available' : 'unavailable';
}

export function projectComputer(machine: UserRuntimeComputerRecord, now = Date.now()): MatrixComputer | null {
  if (machine.provisioningClass === 'owned') {
    const parsed = MatrixComputerSchema.safeParse({
      handle: machine.handle,
      runtimeSlot: machine.runtimeSlot,
      label: OwnedMachineDisplayNameSchema.safeParse(machine.displayName).data ?? 'Own Computer',
      availability: ownedComputerAvailability(machine, now),
      kind: 'owned',
      versionLabel: computerVersionLabel(machine.imageVersion),
      gatewayPath: `/vm/${machine.handle}?runtime=${machine.runtimeSlot}`,
      capabilities: COMPUTER_CAPABILITIES,
    });
    return parsed.success ? parsed.data : null;
  }
  // The existing wire category is presentation only; private machine access
  // remains owner-only through accessibleUserMachinePredicate, not shared-preview rules.
  const preview = machine.provisioningClass === 'private-preview' || isPreviewMachine(machine);
  const parsed = MatrixComputerSchema.safeParse({
    handle: machine.handle,
    runtimeSlot: machine.runtimeSlot,
    label: machine.runtimeSlot === 'primary'
      ? 'Main Computer'
      : preview
        ? 'Preview Computer'
        : 'Additional Computer',
    availability: computerAvailability(machine.status),
    kind: preview ? 'preview' : 'customer',
    versionLabel: computerVersionLabel(machine.imageVersion),
    gatewayPath: machine.runtimeSlot === 'primary'
      ? `/vm/${machine.handle}`
      : `/vm/${machine.handle}?runtime=${machine.runtimeSlot}`,
    capabilities: COMPUTER_CAPABILITIES,
  });
  return parsed.success ? parsed.data : null;
}

function controlPlaneHost(env: NodeJS.ProcessEnv): string | null {
  const configuredOrigin = env.MATRIX_API_ORIGIN?.trim();
  if (!configuredOrigin) return null;
  try {
    const url = new URL(configuredOrigin);
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    const host = url.host.toLowerCase();
    if (isAppDomainHost(host) || isCodeDomainHost(host)) return null;
    return host;
  } catch (err: unknown) {
    if (!(err instanceof TypeError)) {
      console.warn('[platform] API origin validation failed:', typeof err);
    }
    return null;
  }
}

function appControlPlaneHost(env: NodeJS.ProcessEnv): string | null {
  try {
    const url = new URL(appOrigin(env));
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    const host = url.host.toLowerCase();
    return isAppDomainHost(host) ? host : null;
  } catch (err: unknown) {
    if (!(err instanceof TypeError)) {
      console.warn('[platform] App origin validation failed:', typeof err);
    }
    return null;
  }
}

export function createComputerRoutes(opts: {
  db: PlatformDB;
  clerkAuth?: ClerkAuth;
  platformJwtSecret: string;
  legacyContainerRoutingEnabled: boolean;
  resolveIdentity?: typeof resolveAppDomainIdentity;
  resolveSyncIdentity?: typeof resolveSyncBearerIdentity;
  appEnv: NodeJS.ProcessEnv;
  applyNoStoreHeaders: (c: Context) => void;
  logRouteError: (route: string, err: unknown) => void;
  getGatewayUrlForHandle: (handle: string) => string;
}) {
  const routes = new Hono();
  const grants = opts.platformJwtSecret
    ? createDeviceAppGrants({ db: opts.db, jwtSecret: opts.platformJwtSecret, env: opts.appEnv, pilotCohortPolicy: loadPilotCohortPolicy(opts.appEnv) }) : null;
  const resolveIdentity = opts.resolveIdentity ?? resolveAppDomainIdentity;
  const resolveSyncIdentity = opts.resolveSyncIdentity ?? resolveSyncBearerIdentity;
  const sourceRateLimiter = createBoundedRateLimiter(RUNTIME_SELECTION_SOURCE_RATE_MAX);
  const principalRateLimiter = createBoundedRateLimiter(RUNTIME_SELECTION_PRINCIPAL_RATE_MAX);

  function tooManyRuntimeSelectionRequests(c: Context) {
    opts.applyNoStoreHeaders(c);
    c.header('Retry-After', '60');
    return c.json({ error: 'Too many requests' }, 429);
  }

  routes.get('/api/auth/computers', async (c) => {
    const query = ComputerListQuerySchema.safeParse({ include: c.req.query('include') });
    if (!query.success) {
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Invalid request' }, 400);
    }
    if (!opts.platformJwtSecret && !opts.clerkAuth) {
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Computers unavailable' }, 503);
    }

    let identity: AppDomainIdentity | null;
    let ownOnly = false;
    try {
      const deviceApp = grants ? await grants.authorize(c.req.header('authorization')) : { kind: 'other' as const };
      if (deviceApp.kind === 'refused') {
        opts.applyNoStoreHeaders(c);
        return c.json({ error: 'Unauthorized' }, 401);
      }
      ownOnly = deviceApp.kind === 'allowed';
      identity = deviceApp.kind === 'allowed' ? { handle: '', userId: deviceApp.identity.userId } : await resolveIdentity({
        authHeader: c.req.header('authorization'),
        cookieHeader: c.req.header('cookie'),
        clerkAuth: opts.clerkAuth,
        db: opts.db,
        platformJwtSecret: opts.platformJwtSecret,
        allowUnroutedClerkIdentity: true,
        clerkPrincipalOnly: true,
        legacyContainerRoutingEnabled: opts.legacyContainerRoutingEnabled,
        runtimeSlot: 'primary',
      });
    } catch (err: unknown) {
      opts.logRouteError('/api/auth/computers auth', err);
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Computers unavailable' }, 503);
    }
    if (!identity) {
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Unauthorized' }, 401);
    }

    try {
      const requestedSelectedSlot = identity.source === 'auth' ? identity.runtimeSlot ?? null : null;
      const records = await listUserRuntimeComputersByClerkId(
        opts.db,
        identity.userId,
        COMPUTER_QUERY_LIMIT,
        requestedSelectedSlot ?? undefined,
        { includeOwned: query.data.include === 'owned', ownOnly },
      );
      const projected = records.flatMap((record) => {
        const computer = projectComputer(record);
        return computer ? [computer] : [];
      });
      const items = projected.slice(0, COMPUTER_LIST_LIMIT);
      const selectedSlot = requestedSelectedSlot !== null && items.some(
        (item) => item.runtimeSlot === requestedSelectedSlot,
      )
        ? requestedSelectedSlot
        : null;
      const payload = MatrixComputerListSchema.parse({
        items,
        selectedSlot,
        hasMore: projected.length > items.length,
        limit: COMPUTER_LIST_LIMIT,
      });
      opts.applyNoStoreHeaders(c);
      return c.json(payload);
    } catch (err: unknown) {
      opts.logRouteError('/api/auth/computers', err);
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Computers unavailable' }, 503);
    }
  });

  routes.post('/api/auth/runtime-selection', bodyLimit({
    maxSize: RUNTIME_SELECTION_BODY_LIMIT,
    onError: (c) => {
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Request too large' }, 413);
    },
  }), async (c) => {
    const expectedHost = controlPlaneHost(opts.appEnv);
    if (!expectedHost) {
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Runtime selection unavailable' }, 503);
    }
    const requestHost = getTrustedSessionRouteHost(
      c.req.header('host'),
      c.req.header('x-forwarded-host'),
      c.req.header(EDGE_SECRET_HEADER),
      opts.appEnv.EDGE_ROUTER_SECRET,
    ).toLowerCase();
    const expectedAppHost = appControlPlaneHost(opts.appEnv);
    if (requestHost !== expectedHost && requestHost !== expectedAppHost) {
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Not found' }, 404);
    }
    if (!opts.platformJwtSecret) {
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Runtime selection unavailable' }, 503);
    }
    if (!sourceRateLimiter.check(runtimeSelectionSourceKey(c, opts.appEnv.EDGE_ROUTER_SECRET))) {
      return tooManyRuntimeSelectionRequests(c);
    }
    const authHeader = c.req.header('authorization');

    let identity: Awaited<ReturnType<typeof resolveSyncBearerIdentity>>;
    try {
      identity = await resolveSyncIdentity({
        authorization: authHeader,
        db: opts.db,
        platformJwtSecret: opts.platformJwtSecret,
        legacyContainerRoutingEnabled: opts.legacyContainerRoutingEnabled,
      });
    } catch (err: unknown) {
      opts.logRouteError('/api/auth/runtime-selection auth', err);
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Runtime selection unavailable' }, 503);
    }
    const now = Math.floor(Date.now() / 1000);
    const remainingLifetime = identity ? identity.expiresAt - now : 0;
    if (!identity || remainingLifetime <= RUNTIME_SELECTION_EXPIRY_SKEW_SECONDS) {
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Unauthorized' }, 401);
    }
    if (!principalRateLimiter.check(identity.userId)) {
      return tooManyRuntimeSelectionRequests(c);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'BodyLimitError') {
        opts.applyNoStoreHeaders(c);
        return c.json({ error: 'Request too large' }, 413);
      }
      if (!(err instanceof SyntaxError)) {
        opts.logRouteError('/api/auth/runtime-selection parse', err);
      }
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Invalid request' }, 400);
    }
    const parsedBody = RuntimeSelectionRequestSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Invalid request' }, 400);
    }

    try {
      const machine = await getAccessibleRunningUserMachineByClerkId(
        opts.db,
        identity.userId,
        parsedBody.data.slot,
      );
      if (!machine) {
        opts.applyNoStoreHeaders(c);
        return c.json({ error: 'Computer unavailable' }, 404);
      }
      const issued = await issueSyncJwt({
        secret: opts.platformJwtSecret,
        clerkUserId: identity.userId,
        handle: machine.handle,
        gatewayUrl: opts.getGatewayUrlForHandle(machine.handle),
        runtimeSlot: machine.runtimeSlot,
        sessionProvenance: identity.sessionProvenance,
        expiresInSec: remainingLifetime,
        now,
      });
      const payload = RuntimeSelectionResponseSchema.parse({
        accessToken: issued.token,
        expiresAt: issued.expiresAt,
        handle: machine.handle,
        slot: machine.runtimeSlot,
      });
      opts.applyNoStoreHeaders(c);
      return c.json(payload);
    } catch (err: unknown) {
      opts.logRouteError('/api/auth/runtime-selection', err);
      opts.applyNoStoreHeaders(c);
      return c.json({ error: 'Runtime selection unavailable' }, 503);
    }
  });

  return routes;
}
