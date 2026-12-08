import { hasVerifiedClerkBrowserSession, type ClerkAuth } from './clerk-auth.js';
import {
  type PlatformDB,
  getAccessibleActiveUserMachineByClerkId,
  getActiveUserMachineByHandle,
  getContainer,
  getContainerByClerkId,
  getRunningUserMachineByHandle,
} from './db.js';
import { canClerkUserAccessMachine } from './customer-vps-preview.js';
import { verifySyncJwt, type TrustedNativeDeviceClient, type UserSessionProvenance } from './sync-jwt.js';
import { RuntimeSlotSchema } from './customer-vps-schema.js';
import {
  APP_ROUTE_COOKIE,
  APP_SESSION_COOKIE,
  CODE_SESSION_COOKIE,
  NATIVE_APP_SESSION_COOKIE,
  SHELL_ROUTE_COOKIE,
  SHELL_RUNTIME_SLOT_COOKIE,
  isValidNativeAppSessionProof,
  readCookie,
} from './session-cookies.js';
import { HANDLE_PATTERN } from './platform-route-utils.js';
import {
  isAppDomainStaticAssetPath,
} from './session-routing-proxy.js';

export interface ExplicitVmRoute {
  handle: string;
  runtimeSlot?: string;
  upstreamPath: string;
}

const NATIVE_APP_STREAM_PATH = /^\/api\/native-apps\/sessions\/session_[A-Za-z0-9_-]{24,96}\/stream(?:\/|$)/;
const NATIVE_APP_STREAM_CAPABILITY_PATH = /^\/api\/native-apps\/sessions\/session_[A-Za-z0-9_-]{24,96}\/stream\/stream_[A-Za-z0-9_-]{24,96}(?:\/|$)/;

export interface AppDomainIdentity {
  handle: string;
  userId: string;
  runtimeSlot?: string;
  source?: 'auth' | 'mobile-session' | 'static-route';
  /** True only after the bearer itself has passed Matrix sync-JWT verification. */
  verifiedSyncBearer?: boolean;
  /** Verified signed session origin, independent of bearer/cookie transport. */
  sessionProvenance?: UserSessionProvenance;
  /** Epoch seconds of the verified source JWT; absent for fresh Clerk authentication. */
  sessionExpiresAt?: number;
  /** Server-only positive human evidence; separate from ordinary routing lifetime. */
  verifiedHumanBrowserExpiresAt?: number;
  verifiedHumanDevice?: { client: TrustedNativeDeviceClient; expiresAt: number };
}

export interface SyncBearerIdentity {
  handle: string;
  userId: string;
  runtimeSlot?: string;
  expiresAt: number;
  sessionProvenance?: UserSessionProvenance;
}

export function readMobileAppSessionRoutingHandle(path: string, rawUrl: string): string | null {
  if (!(path === '/apps' || path.startsWith('/apps/'))) {
    return null;
  }
  let token: string | null = null;
  try {
    token = new URL(rawUrl).searchParams.get('session');
  } catch (err: unknown) {
    if (!(err instanceof TypeError)) {
      console.warn('[platform] Failed to parse app session URL:', err instanceof Error ? err.message : String(err));
    }
    return null;
  }
  if (!token) return null;
  const separator = token.indexOf('.');
  if (separator <= 0) return null;
  const handle = token.slice(0, separator);
  return HANDLE_PATTERN.test(handle) ? handle : null;
}

export function readMobileAppRouteCookie(path: string, cookieHeader: string | undefined): string | null {
  if (!(path === '/apps' || path.startsWith('/apps/'))) {
    return null;
  }
  const handle = readCookie(cookieHeader, APP_ROUTE_COOKIE);
  return handle && HANDLE_PATTERN.test(handle) ? handle : null;
}

function getAppRouteCookiePath(path: string): string | null {
  const match = path.match(/^\/apps\/([^/?#]+)/);
  if (!match?.[1]) return null;
  return `/apps/${match[1]}/`;
}

export function buildAppRouteCookie(handle: string, path: string): string | null {
  const cookiePath = getAppRouteCookiePath(path);
  if (!cookiePath) return null;
  return [
    `${APP_ROUTE_COOKIE}=${encodeURIComponent(handle)}`,
    `Path=${cookiePath}`,
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Max-Age=600',
  ].join('; ');
}

export function readShellRouteCookie(path: string, cookieHeader: string | undefined): string | null {
  if (!isAppDomainStaticAssetPath(path)) {
    return null;
  }
  const handle = readCookie(cookieHeader, SHELL_ROUTE_COOKIE);
  return handle && HANDLE_PATTERN.test(handle) ? handle : null;
}

export function buildShellRouteCookie(handle: string): string {
  return [
    `${SHELL_ROUTE_COOKIE}=${encodeURIComponent(handle)}`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Max-Age=600',
  ].join('; ');
}

export function buildShellRuntimeSlotCookie(runtimeSlot: string): string {
  return [
    `${SHELL_RUNTIME_SLOT_COOKIE}=${encodeURIComponent(runtimeSlot)}`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Max-Age=600',
  ].join('; ');
}

export function readShellRuntimeSlotCookie(path: string, cookieHeader: string | undefined): string | null {
  if (!isAppDomainStaticAssetPath(path)) {
    return null;
  }
  const runtimeSlot = readCookie(cookieHeader, SHELL_RUNTIME_SLOT_COOKIE);
  const parsed = RuntimeSlotSchema.safeParse(runtimeSlot);
  return parsed.success ? parsed.data : null;
}

export function readExplicitVmRoute(path: string): ExplicitVmRoute | null {
  const match = path.match(/^\/vm\/([^/]+)(?:\/(.*))?$/);
  if (!match?.[1] || !HANDLE_PATTERN.test(match[1])) return null;
  let rest = match[2];
  let runtimeSlot: string | undefined;
  const runtimeMatch = rest?.match(/^~runtime\/([^/]+)(?:\/(.*))?$/);
  if (runtimeMatch) {
    const parsedRuntimeSlot = RuntimeSlotSchema.safeParse(runtimeMatch[1]);
    if (!parsedRuntimeSlot.success) return null;
    runtimeSlot = parsedRuntimeSlot.data;
    rest = runtimeMatch[2];
  }
  return {
    handle: match[1],
    ...(runtimeSlot ? { runtimeSlot } : {}),
    upstreamPath: rest ? `/${rest}` : '/',
  };
}

const INTERNAL_RUNTIME_API = /^\/api\/internal(?:\/|$)/;

function targetsInternalRuntimeApi(path: string): boolean {
  if (INTERNAL_RUNTIME_API.test(path)) return true;
  const upstream = readExplicitVmRoute(path)?.upstreamPath;
  return upstream !== undefined && (
    INTERNAL_RUNTIME_API.test(upstream)
    || INTERNAL_RUNTIME_API.test(new URL(upstream, 'https://app.matrix-os.com').pathname)
  );
}

/** Reserve the namespace before adding runtime credentials, including paths an upstream may normalize. */
export function isInternalRuntimeApiPath(path: string): boolean {
  for (let pass = 0; pass < 4; pass += 1) {
    const collapsed = ('/' + path).replace(/[/\\]+/g, '/');
    const normalized = new URL(collapsed, 'https://app.matrix-os.com').pathname;
    if (targetsInternalRuntimeApi(collapsed) || (normalized !== collapsed && targetsInternalRuntimeApi(normalized))) {
      return true;
    }
    // Decode ASCII escapes on their own so an unrelated malformed escape cannot hide the prefix.
    const decoded = path.replace(/%([0-7][a-f0-9])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    if (decoded === path) return false;
    path = decoded;
  }
  // Refuse ambiguous paths that need more decoding passes.
  return true;
}

export function readExplicitVmWebSocketRoute(path: string): ExplicitVmRoute | null {
  try {
    const url = new URL(path, 'https://app.matrix-os.com');
    return readExplicitVmRoute(url.pathname);
  } catch (err: unknown) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

export function buildExplicitVmWebSocketUpstreamPath(path: string): string {
  try {
    const url = new URL(path, 'https://app.matrix-os.com');
    const route = readExplicitVmRoute(url.pathname);
    if (!route) return path;
    return `${route.upstreamPath}${url.search}`;
  } catch (err: unknown) {
    if (err instanceof TypeError) return path;
    throw err;
  }
}

export function isNativeAppStreamPath(path: string): boolean {
  return NATIVE_APP_STREAM_PATH.test(path);
}

export function hasExplicitVmNativeAppStreamCapability(
  method: string,
  route: ExplicitVmRoute,
): boolean {
  // The route only selects the gateway capability endpoint. The gateway still
  // timing-safely validates the full random stream token against a live session.
  return (method === 'GET' || method === 'HEAD')
    && NATIVE_APP_STREAM_CAPABILITY_PATH.test(route.upstreamPath);
}

export function readAppDomainRouteCookie(path: string, cookieHeader: string | undefined): string | null {
  // Gateway traffic must be selected by a tab-scoped explicit route (or the
  // signed app session), never by the process-wide browser cookie. Otherwise
  // opening one computer in another tab silently moves API calls in this tab.
  return readShellRouteCookie(path, cookieHeader);
}

function isSyncJwtAuthError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const errorWithCode = err as Error & { code?: unknown };
  const errorCode = typeof errorWithCode.code === 'string'
    ? errorWithCode.code
    : '';
  return (
    err.name.startsWith('JWT') ||
    err.name.startsWith('JWS') ||
    err.name.startsWith('JOSE') ||
    errorCode.startsWith('ERR_JOSE_') ||
    err.message === 'Invalid sync JWT claims' ||
    err.message.startsWith('JWT handle ')
  );
}

export async function resolveSyncBearerIdentity(opts: {
  authorization: string | undefined;
  db: PlatformDB;
  platformJwtSecret: string;
  legacyContainerRoutingEnabled?: boolean;
}): Promise<SyncBearerIdentity | null> {
  const match = /^Bearer ([^\s]+)$/.exec(opts.authorization ?? '');
  const token = match?.[1];
  if (!token || token.length < 32 || token.length > 8192) return null;

  let claims: Awaited<ReturnType<typeof verifySyncJwt>>;
  try {
    claims = await verifySyncJwt(token, { secret: opts.platformJwtSecret });
  } catch (err: unknown) {
    if (isSyncJwtAuthError(err)) return null;
    throw err;
  }

  const runtimeSlot = RuntimeSlotSchema.safeParse(claims.runtime_slot).success
    ? claims.runtime_slot
    : undefined;
  const record = opts.legacyContainerRoutingEnabled === false
    ? undefined
    : await getContainer(opts.db, claims.handle);
  if (record?.clerkUserId === claims.sub) {
    return {
      handle: record.handle,
      userId: record.clerkUserId,
      runtimeSlot,
      expiresAt: claims.exp,
      sessionProvenance: claims.session_provenance,
    };
  }

  const machine = await getActiveUserMachineByHandle(opts.db, claims.handle, runtimeSlot);
  if (!machine || !canClerkUserAccessMachine(machine, claims.sub)) return null;
  return {
    handle: machine.handle,
    userId: claims.sub,
    runtimeSlot: machine.runtimeSlot,
    expiresAt: claims.exp,
    sessionProvenance: claims.session_provenance,
  };
}

export async function resolveAppDomainIdentity(opts: {
  authHeader: string | undefined;
  cookieHeader: string | undefined;
  clerkAuth?: ClerkAuth;
  db: PlatformDB;
  platformJwtSecret: string;
  allowUnroutedClerkIdentity?: boolean;
  clerkPrincipalOnly?: boolean;
  legacyContainerRoutingEnabled?: boolean;
  requestedHandle?: string | null;
  runtimeSlot: string;
  wsToken?: string | null;
}): Promise<AppDomainIdentity | null> {
  const codeSessionToken = readCookie(opts.cookieHeader, CODE_SESSION_COOKIE);
  const appSessionToken = readCookie(opts.cookieHeader, APP_SESSION_COOKIE);
  const bearerToken =
    opts.authHeader?.startsWith('Bearer ')
      ? opts.authHeader.slice(7)
      : opts.wsToken ?? appSessionToken ?? codeSessionToken;

  if (bearerToken && opts.platformJwtSecret) {
    try {
      const claims = await verifySyncJwt(bearerToken, { secret: opts.platformJwtSecret });
      // Ordinary auth retains its clock tolerance; expired sessions gain no new personal authority.
      const sessionProvenance = claims.exp > Math.floor(Date.now() / 1000) ? claims.session_provenance : undefined;
      const humanEvidence = {
        ...(claims.verified_human_browser === true && sessionProvenance === 'clerk-browser'
          ? { verifiedHumanBrowserExpiresAt: claims.exp } : {}),
        ...(claims.verified_human_device === true && claims.client && sessionProvenance === 'clerk-device'
          ? { verifiedHumanDevice: { client: claims.client, expiresAt: claims.exp } } : {}),
      };
      const verifiedSyncBearer = opts.authHeader?.startsWith('Bearer ') === true;
      if (bearerToken === appSessionToken && opts.clerkAuth) {
        const clerkToken = opts.clerkAuth.extractToken(undefined, opts.cookieHeader);
        if (clerkToken) {
          const clerkResult = await opts.clerkAuth.verify(clerkToken);
          if (clerkResult.authenticated && clerkResult.userId && clerkResult.userId !== claims.sub) {
            return null;
          }
        }
      }
      const runtimeSlot = RuntimeSlotSchema.safeParse(claims.runtime_slot).success
        ? claims.runtime_slot
        : undefined;
      // Browser app sessions establish the principal; shell cookies may select
      // an owned computer or an explicitly shared preview for that principal.
      if (bearerToken === appSessionToken && opts.requestedHandle && !opts.clerkPrincipalOnly) {
        let requestedMachine = await getActiveUserMachineByHandle(
          opts.db,
          opts.requestedHandle,
          opts.runtimeSlot,
        );
        if (!requestedMachine && opts.runtimeSlot === 'primary') {
          requestedMachine = await getActiveUserMachineByHandle(opts.db, opts.requestedHandle);
        }
        if (requestedMachine && canClerkUserAccessMachine(requestedMachine, claims.sub)) {
          return {
            handle: requestedMachine.handle,
            userId: claims.sub,
            runtimeSlot: requestedMachine.runtimeSlot,
            source: 'auth',
            verifiedSyncBearer,
            sessionProvenance,
            sessionExpiresAt: claims.exp,
            ...humanEvidence,
          };
        }
      }
      if (opts.clerkPrincipalOnly) {
        return {
          handle: claims.handle,
          userId: claims.sub,
          runtimeSlot,
          source: 'auth',
          verifiedSyncBearer,
          sessionProvenance,
          sessionExpiresAt: claims.exp,
          ...humanEvidence,
        };
      }
      const record = opts.legacyContainerRoutingEnabled === false
        ? undefined
        : await getContainer(opts.db, claims.handle);
      if (record?.clerkUserId === claims.sub) {
        return {
          handle: record.handle,
          userId: record.clerkUserId,
          source: 'auth',
          verifiedSyncBearer,
          sessionProvenance,
          sessionExpiresAt: claims.exp,
          ...humanEvidence,
        };
      }
      const machine = await getRunningUserMachineByHandle(opts.db, claims.handle, runtimeSlot);
      if (machine && canClerkUserAccessMachine(machine, claims.sub)) {
        return {
          handle: machine.handle,
          userId: claims.sub,
          runtimeSlot: machine.runtimeSlot,
          source: 'auth',
          verifiedSyncBearer,
          sessionProvenance,
          sessionExpiresAt: claims.exp,
          ...humanEvidence,
        };
      }
      const activeMachine = await getActiveUserMachineByHandle(opts.db, claims.handle, runtimeSlot);
      if (!activeMachine || !canClerkUserAccessMachine(activeMachine, claims.sub)) {
        return null;
      }
      return {
        handle: activeMachine.handle,
        userId: claims.sub,
        runtimeSlot: activeMachine.runtimeSlot,
        source: 'auth',
        verifiedSyncBearer,
        sessionProvenance,
        sessionExpiresAt: claims.exp,
        ...humanEvidence,
      };
    } catch (err: unknown) {
      if (!isSyncJwtAuthError(err)) {
        throw err;
      }
      // Fall through to Clerk session auth.
    }
  }

  if (!opts.clerkAuth) {
    return null;
  }

  const token = opts.clerkAuth.extractToken(opts.authHeader, opts.cookieHeader);
  if (!token) {
    return null;
  }

  const result = await opts.clerkAuth.verify(token);
  if (!result.authenticated || !result.userId) {
    return null;
  }
  const verifiedHumanBrowser = hasVerifiedClerkBrowserSession(result, result.userId)
    ? { verifiedHumanBrowserExpiresAt: result.tokenExpiresAt } : {};

  if (opts.clerkPrincipalOnly) {
    return {
      handle: '',
      userId: result.userId,
      source: 'auth',
      sessionProvenance: 'clerk-browser',
      ...verifiedHumanBrowser,
    };
  }

  if (opts.requestedHandle) {
    let requestedMachine = await getActiveUserMachineByHandle(
      opts.db,
      opts.requestedHandle,
      opts.runtimeSlot,
    );
    if (!requestedMachine && opts.runtimeSlot === 'primary') {
      requestedMachine = await getActiveUserMachineByHandle(opts.db, opts.requestedHandle);
    }
    if (requestedMachine && canClerkUserAccessMachine(requestedMachine, result.userId)) {
      return {
        handle: requestedMachine.handle,
        userId: result.userId,
        runtimeSlot: requestedMachine.runtimeSlot,
        source: 'auth',
        sessionProvenance: 'clerk-browser',
        ...verifiedHumanBrowser,
      };
    }
  }

  const record = opts.legacyContainerRoutingEnabled === false
    ? undefined
    : await getContainerByClerkId(opts.db, result.userId);
  if (record) {
    return {
      handle: record.handle,
      userId: result.userId,
      source: 'auth',
      sessionProvenance: 'clerk-browser',
      ...verifiedHumanBrowser,
    };
  }
  let machine = opts.runtimeSlot !== 'primary'
    ? await getAccessibleActiveUserMachineByClerkId(opts.db, result.userId, opts.runtimeSlot)
    : undefined;
  if (!machine) {
    machine = await getAccessibleActiveUserMachineByClerkId(opts.db, result.userId);
  }
  if (!machine) {
    if (opts.allowUnroutedClerkIdentity) {
      return {
        handle: '',
        userId: result.userId,
        source: 'auth',
        sessionProvenance: 'clerk-browser',
        ...verifiedHumanBrowser,
      };
    }
    return null;
  }

  return {
    handle: machine.handle,
    userId: result.userId,
    runtimeSlot: machine.runtimeSlot,
    source: 'auth',
    sessionProvenance: 'clerk-browser',
    ...verifiedHumanBrowser,
  };
}

/** Whatever is issued from a JWT must not outlive it, with or without a recorded provenance. */
export function renewedUserSessionLifetime(identity: AppDomainIdentity, defaultLifetime: number, now = Math.floor(Date.now() / 1000)): number {
  return identity.sessionExpiresAt === undefined ? defaultLifetime
    : Math.max(0, Math.min(defaultLifetime, identity.sessionExpiresAt - now));
}

export function shouldMarkNativeAppSession(
  identity: AppDomainIdentity,
  authHeader: string | undefined,
  cookieHeader: string | undefined,
  platformJwtSecret: string,
): boolean {
  if (identity.source !== 'auth') return false;
  if (identity.verifiedSyncBearer && authHeader?.startsWith('Bearer ')) return true;
  return isValidNativeAppSessionProof(
    readCookie(cookieHeader, APP_SESSION_COOKIE),
    readCookie(cookieHeader, NATIVE_APP_SESSION_COOKIE),
    platformJwtSecret,
  );
}
