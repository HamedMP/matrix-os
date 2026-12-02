import { createHmac } from 'node:crypto';
import { buildPlatformVerificationToken } from './platform-token.js';
import {
  APP_SESSION_COOKIE,
  APP_SESSION_ONLY_PROXY_HEADER,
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
 * Tells the gateway that this app page belongs to an app session in a browser
 * without owner authority (Electron app partitions, Native Mobile WebViews).
 * Without the proof the gateway sandboxes the page. It is keyed with the
 * runtime credential and bound to one app; inbound copies are never forwarded.
 */
export function applyAppSessionOnlyProof(headers: Headers, input: {
  identity: AppDomainIdentity;
  path: string;
  cookieHeader: string | undefined;
  handle: string;
  platformSecret: string;
}): void {
  headers.delete(APP_SESSION_ONLY_PROXY_HEADER);
  const slug = /^\/apps\/([a-z0-9][a-z0-9-]{0,63})(?:\/|$)/.exec(input.path)?.[1];
  if (!slug || !input.platformSecret || input.identity.source !== 'mobile-session') return;
  if (hasOwnerLoginCookie(input.cookieHeader)) return;
  headers.set(APP_SESSION_ONLY_PROXY_HEADER, createHmac('sha256', buildPlatformVerificationToken(input.handle, input.platformSecret))
    .update(`app-session-only:${slug}`).digest('hex'));
}
