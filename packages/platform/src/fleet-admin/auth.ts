import type { Context } from 'hono';
import {
  FLEET_ADMIN_APP_CONTEXT_HEADER,
  fleetPermissions,
  parseFleetAppContextHeader,
  type FleetAdminErrorCode,
  type FleetAppContext,
  type FleetPermission,
  type FleetRole,
} from '@matrix-os/contracts/fleet-admin';
import { hasVerifiedClerkBrowserSession, type ClerkAuth } from '../clerk-auth.js';
import { CLERK_DEFAULT_ROLES } from '../organizations/roles.js';
import { isSyncJwtConfigError, isUserSessionProvenance, verifySyncJwt, type UserSessionProvenance } from '../sync-jwt.js';
import { FleetAdminError } from './errors.js';

/**
 * Spec 2731 §3 and §8 (ENG-623): who may use the fleet admin API. A request
 * passes only with all of: a human staff session (Clerk browser session, or a
 * device sync JWT established by Clerk), the panel flag on for that person,
 * current non-guest membership in the internal Clerk org, an active fleet
 * grant, and a verified app context. Role and permissions always come from
 * the viewer; the app owner's authority is never used.
 */

export interface FleetViewer {
  actorId: string;
  provenance: UserSessionProvenance;
  /** Present for a Clerk session token; used later for step-up. */
  sessionId?: string;
  /** Minutes since the last Clerk factor verification; only Clerk browser sessions carry it. */
  factorAgeMinutes?: number;
}

export interface FleetActor extends FleetViewer {
  role: FleetRole;
  permissions: FleetPermission[];
  appContext: FleetAppContext;
  features: { panel: boolean; money: boolean };
}

export type FleetViewerResolver = (c: Context) => Promise<FleetViewer | null>;

export function createFleetViewerResolver(opts: {
  clerkAuth?: Pick<ClerkAuth, 'extractToken' | 'verify'>;
  platformJwtSecret?: string;
  nowSeconds?: () => number;
}): FleetViewerResolver {
  const nowSeconds = opts.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  return async (c) => {
    const authorization = c.req.header('authorization');
    const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : undefined;
    // A device session reaches the API as a platform sync JWT. Only tokens a
    // verified Clerk exchange or device approval minted carry a provenance;
    // machine and runtime credentials never do, so they are refused here.
    if (bearer && opts.platformJwtSecret) {
      try {
        const claims = await verifySyncJwt(bearer, { secret: opts.platformJwtSecret });
        if (claims.exp <= nowSeconds() || !isUserSessionProvenance(claims.session_provenance)) return null;
        // An approved device keeps its device provenance. A browser-labelled
        // token counts only with the server-issued human-browser evidence: the
        // app-session exchange labels every Clerk token as a browser, including
        // ones that never were a live browser session.
        if (claims.session_provenance === 'clerk-browser' && claims.verified_human_browser !== true) return null;
        return { actorId: claims.sub, provenance: claims.session_provenance };
      } catch (err: unknown) {
        // A misconfigured secret is a server fault. Anything else means this
        // is not a valid sync JWT; it may still be a Clerk session bearer.
        if (isSyncJwtConfigError(err)) throw err;
      }
    }
    if (!opts.clerkAuth) return null;
    const token = opts.clerkAuth.extractToken(authorization, c.req.header('cookie'));
    if (!token) return null;
    const result = await opts.clerkAuth.verify(token);
    if (!result.authenticated || !result.userId) return null;
    // Only a live Clerk browser session (session id, unexpired token) is a
    // human staff browser; other valid Clerk JWTs for the same subject are not.
    if (!hasVerifiedClerkBrowserSession(result, result.userId, nowSeconds())) return null;
    return {
      actorId: result.userId,
      provenance: 'clerk-browser',
      ...(result.sessionId ? { sessionId: result.sessionId } : {}),
      ...(result.factorVerificationAgeMinutes !== undefined ? { factorAgeMinutes: result.factorVerificationAgeMinutes } : {}),
    };
  };
}

/** Membership facts for the internal org; both must come from fresh, positive evidence. */
export interface FleetMembership {
  isCurrentMember(organizationId: string, actorId: string): Promise<boolean>;
  /** The stored Clerk role, or null when the actor holds no membership. */
  membershipRole(organizationId: string, actorId: string): Promise<string | null>;
}

export interface FleetGrantReader {
  activeRole(actorId: string): Promise<FleetRole | null>;
}

export interface FleetFlagReader {
  panelEnabled(actorId: string): Promise<boolean>;
  moneyEnabled(actorId: string): Promise<boolean>;
}

export type FleetAppContextDecision = 'ok' | 'expired' | 'forbidden';

export interface FleetAppContextVerifier {
  verify(context: FleetAppContext, actorId: string): Promise<FleetAppContextDecision>;
}

export interface FleetAdminAuthOptions {
  resolveViewer: FleetViewerResolver;
  internalOrganizationId: string | null;
  membership: FleetMembership | undefined;
  grants: FleetGrantReader;
  flags: FleetFlagReader;
  appContext: FleetAppContextVerifier;
}

const NON_GUEST_ROLES: ReadonlySet<string> = new Set(CLERK_DEFAULT_ROLES);

export interface FleetAuthorizeOptions {
  /** Only the platform-served approval page may use the `platform_page` context. */
  allowPlatformPage?: boolean;
}

export function createFleetAdminAuth(options: FleetAdminAuthOptions) {
  async function authorize(c: Context, routeOptions: FleetAuthorizeOptions = {}): Promise<FleetActor> {
    let viewer: FleetViewer | null;
    try {
      viewer = await options.resolveViewer(c);
    } catch (err: unknown) {
      throw new FleetAdminError('unavailable', { cause: err });
    }
    if (!viewer) throw new FleetAdminError('unauthorized');

    // A misconfigured internal org or missing projection is a server problem,
    // not a missing user: fail closed with 503.
    if (!options.internalOrganizationId || !options.membership) throw new FleetAdminError('unavailable');

    const [panel, money] = await settleDependency(Promise.all([
      options.flags.panelEnabled(viewer.actorId),
      options.flags.moneyEnabled(viewer.actorId),
    ]));
    // Every refusal before the grant is the same `not_staff`, so the response
    // never reveals whether the feature, the membership or the grant was missing.
    if (!panel) throw new FleetAdminError('not_staff');

    // The membership check may refresh the stored membership from Clerk, so
    // the role is read only after it settles: a member demoted to guest must
    // not pass on the role stored before the refresh.
    const organizationId = options.internalOrganizationId;
    const membership = options.membership;
    const member = await settleDependency(membership.isCurrentMember(organizationId, viewer.actorId));
    if (!member) throw new FleetAdminError('not_staff');
    const [membershipRole, role] = await settleDependency(Promise.all([
      membership.membershipRole(organizationId, viewer.actorId),
      options.grants.activeRole(viewer.actorId),
    ]));
    if (membershipRole === null || !NON_GUEST_ROLES.has(membershipRole) || !role) {
      throw new FleetAdminError('not_staff');
    }

    const appContext = parseFleetAppContextHeader(c.req.header(FLEET_ADMIN_APP_CONTEXT_HEADER));
    if (!appContext) throw new FleetAdminError('forbidden');
    if (appContext.kind === 'platform_page' && !routeOptions.allowPlatformPage) throw new FleetAdminError('forbidden');
    const decision = await settleDependency(options.appContext.verify(appContext, viewer.actorId));
    if (decision === 'expired') throw new FleetAdminError('expired');
    if (decision !== 'ok') throw new FleetAdminError('forbidden');

    return {
      ...viewer,
      role,
      permissions: fleetPermissions(role),
      appContext,
      features: { panel, money: money && fleetPermissions(role).includes('fleet:billing') },
    };
  }

  return { authorize };
}

export type FleetAdminAuth = ReturnType<typeof createFleetAdminAuth>;

export function requirePermission(actor: FleetActor, permission: FleetPermission): void {
  if (!actor.permissions.includes(permission)) throw new FleetAdminError('forbidden');
}

async function settleDependency<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err: unknown) {
    throw new FleetAdminError('unavailable', { cause: err });
  }
}

export type { FleetAdminErrorCode };
