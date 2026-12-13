import type { Context } from 'hono';
import type { ClerkAuth } from './clerk-auth.js';
import type { PlatformDB } from './db.js';
import { resolveAppDomainIdentity } from './session-routing-identity.js';
import { isAppDomainHost } from './ws-upgrade.js';

export interface StudioOwnerSessionOptions {
  db: PlatformDB;
  clerkAuth?: ClerkAuth;
  platformJwtSecret: string;
}

function hasSameAppOrigin(c: Context): boolean {
  const origin = c.req.header('origin');
  const site = c.req.header('sec-fetch-site');
  if (!origin || (site !== undefined && site !== 'same-origin') || !URL.canParse(origin)) return false;
  const url = new URL(origin);
  const host = c.req.header('host') ?? new URL(c.req.url).host;
  const local = url.hostname === 'app.localhost';
  return isAppDomainHost(host) && url.host === host.toLowerCase() && url.origin === origin
    && (url.protocol === 'https:' || (local && url.protocol === 'http:'));
}

export async function resolveStudioOwner(c: Context, deps: StudioOwnerSessionOptions, write: boolean): Promise<string | null> {
  const identity = await resolveAppDomainIdentity({
    authHeader: c.req.header('authorization'),
    cookieHeader: !write || hasSameAppOrigin(c) ? c.req.header('cookie') : undefined,
    db: deps.db,
    clerkAuth: deps.clerkAuth,
    platformJwtSecret: deps.platformJwtSecret,
    allowUnroutedClerkIdentity: true,
    clerkPrincipalOnly: true,
    runtimeSlot: 'primary',
  });
  return identity?.userId ?? null;
}
