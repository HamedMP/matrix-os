import type { ClerkAuth } from '../clerk-auth.js';
import type { PlatformDB } from '../db.js';
import { resolveAppDomainIdentity } from '../session-routing-identity.js';

export function computeEnrollmentOwner(deps: {
  db: PlatformDB; clerkAuth?: ClerkAuth; platformJwtSecret: string; publicOrigin: string;
}) {
  return async (request: Request): Promise<string | null> => {
    const authHeader = request.headers.get('authorization') ?? undefined;
    if (authHeader !== undefined && !/^Bearer [^\s,]{1,8192}$/.test(authHeader)) return null;
    const origin = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    const readOnly = request.method === 'GET' || request.method === 'HEAD';
    const allowCookie = !authHeader && (origin === deps.publicOrigin || (origin === null && readOnly))
      && (site === null || site === 'same-origin' || (readOnly && site === 'none'));
    const cookieHeader = allowCookie ? request.headers.get('cookie') ?? undefined : undefined;
    if (!authHeader && !cookieHeader) return null;

    const identity = await resolveAppDomainIdentity({ db: deps.db, clerkAuth: deps.clerkAuth,
      platformJwtSecret: deps.platformJwtSecret, authHeader, cookieHeader,
      clerkPrincipalOnly: true, runtimeSlot: 'primary' });
    if (identity?.source !== 'auth') return null;
    const now = Math.floor(Date.now() / 1000);
    if (identity.sessionProvenance === 'clerk-browser' && (identity.verifiedHumanBrowserExpiresAt ?? 0) > now) return identity.userId;
    // Only the platform device flow can attest one of the trusted Desktop clients.
    if (identity.verifiedSyncBearer && identity.sessionProvenance === 'clerk-device'
      && identity.verifiedHumanDevice && identity.verifiedHumanDevice.expiresAt > now) return identity.userId;
    return null;
  };
}
