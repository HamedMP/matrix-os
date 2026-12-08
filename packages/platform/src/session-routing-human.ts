import { HUMAN_UNVERIFIED_PROXY_HEADER, NATIVE_APP_SESSION_PROXY_HEADER } from './session-cookies.js';
import { type AppDomainIdentity, shouldMarkNativeAppSession } from './session-routing-identity.js';
import { setVerifiedHumanDeviceProxyHeader } from './session-routing-proxy.js';

export function hasCurrentHumanBrowserProof(identity: AppDomainIdentity, now: number): boolean {
  return identity.source === 'auth' && identity.sessionProvenance === 'clerk-browser'
    && identity.verifiedHumanBrowserExpiresAt !== undefined && identity.verifiedHumanBrowserExpiresAt > now;
}

/** Rebuild the runtime's human-session headers from the platform's verified identity. */
export function setHumanSessionProxyHeaders(
  headers: Headers, identity: AppDomainIdentity, authHeader: string | undefined,
  cookieHeader: string | undefined, platformJwtSecret: string, runtimeToken: string | undefined,
): void {
  if (identity.source !== 'auth') return;
  if (!hasCurrentHumanBrowserProof(identity, Math.floor(Date.now() / 1000))) {
    headers.set(HUMAN_UNVERIFIED_PROXY_HEADER, '1');
  }
  if (shouldMarkNativeAppSession(identity, authHeader, cookieHeader, platformJwtSecret)) {
    headers.set(NATIVE_APP_SESSION_PROXY_HEADER, '1');
    setVerifiedHumanDeviceProxyHeader(headers, identity, runtimeToken);
  }
}
