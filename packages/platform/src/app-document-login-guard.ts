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

/**
 * An app page routed by its launch URL or route cookie alone never gets the real
 * origin in a browser that holds an owner login. The gateway cannot see these
 * cookies. Policies combine, so this only ever adds to the gateway's decision.
 */
export function isolateAppDocumentBesideLogin(
  headers: Headers,
  identity: AppDomainIdentity,
  cookieHeader: string | undefined,
): void {
  if (identity.source !== 'mobile-session' || !hasOwnerLoginCookie(cookieHeader)) return;
  headers.append('content-security-policy', 'sandbox allow-scripts allow-forms allow-popups allow-downloads');
}
