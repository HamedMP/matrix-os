import { NEVER_CACHED_HEADERS } from '@matrix-os/contracts';
import {
  APP_SESSION_COOKIE,
  CLERK_CLIENT_UAT_COOKIE,
  CLERK_SESSION_COOKIE,
  CODE_SESSION_COOKIE,
} from './session-cookies.js';
import type { AppDomainIdentity } from './session-routing-identity.js';

/** Any sign of an owner login, even an expired one: the browser can renew it. */
function hasOwnerLoginCookie(cookieHeader: string | undefined): boolean {
  return (cookieHeader ?? '').split(';').some((part) => {
    const [name = '', ...value] = part.trim().split('=');
    if (name === APP_SESSION_COOKIE || name === CODE_SESSION_COOKIE) return true;
    if (name === CLERK_SESSION_COOKIE || name.startsWith(`${CLERK_SESSION_COOKIE}_`)) return true;
    // Clerk keeps this cookie at "0" in a browser that is signed out.
    return (name === CLERK_CLIENT_UAT_COOKIE || name.startsWith(`${CLERK_CLIENT_UAT_COOKIE}_`))
      && value.join('=') !== '0';
  });
}

function opensAppBesideLogin(identity: AppDomainIdentity, cookieHeader: string | undefined): boolean {
  return identity.source === 'mobile-session' && hasOwnerLoginCookie(cookieHeader);
}

/**
 * An app page routed by its launch URL or route cookie alone never gets the real
 * origin in a browser that holds an owner login. The gateway cannot see these
 * cookies. Policies combine, so this only ever adds to the gateway's decision.
 * Returns a response only when it replaces the upstream's.
 */
export function isolateAppDocumentBesideLogin(
  upstreamStatus: number,
  headers: Headers,
  identity: AppDomainIdentity,
  cookieHeader: string | undefined,
): Response | null {
  if (!opensAppBesideLogin(identity, cookieHeader)) return null;
  // The validators were withheld, so nobody asked for this 304: as in the gateway,
  // there is no full response to send.
  if (upstreamStatus === 304) {
    return new Response('Bad gateway', { status: 502, headers: { ...NEVER_CACHED_HEADERS, 'X-Content-Type-Options': 'nosniff' } });
  }
  headers.append('content-security-policy', 'sandbox allow-scripts allow-forms allow-popups allow-downloads');
  return null;
}

/** The sandbox must join a full response: on a 304 it would replace the stored policy. */
export function withholdValidatorsBesideLogin(
  headers: Headers,
  identity: AppDomainIdentity,
  cookieHeader: string | undefined,
): void {
  if (!opensAppBesideLogin(identity, cookieHeader)) return;
  headers.delete('if-none-match');
  headers.delete('if-modified-since');
}
