import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createBoundedRateLimiter, runtimeSelectionSourceKey } from './request-admission.js';
import { readExplicitVmRoute } from './session-routing-identity.js';

/** The gateway's own cap on `POST /api/mobile/actions` (spec 2794 §6). */
export const MOBILE_ACTION_RELAY_MAX_BODY_BYTES = 1024;
/** Push actions one source may send in a minute, across every computer. */
export const MOBILE_ACTION_RELAY_SOURCE_RATE_MAX = 60;

/**
 * `POST /vm/<handle>[/~runtime/<slot>]/api/mobile/actions`: the one gateway
 * path the session proxy forwards with no credentials. Session routing and the
 * admission below share this test, so the open path is always the limited one.
 */
export function isMobileActionRelayRequest(method: string, path: string): boolean {
  return method === 'POST' && readExplicitVmRoute(path)?.upstreamPath === '/api/mobile/actions';
}

/**
 * Admission for the credential-less push-action relay. It runs before the
 * session proxy looks up the computer or reads the body: a per-source limit
 * (the limiter keeps at most 10,000 sources and evicts the least recent),
 * then the gateway's 1 KiB body cap. Refusals use the gateway's error codes,
 * so the phone reads the same answer from either hop.
 */
export function createMobileActionRelayAdmission(options: { edgeSecret: string | undefined }): MiddlewareHandler {
  const sources = createBoundedRateLimiter(MOBILE_ACTION_RELAY_SOURCE_RATE_MAX);
  const cap = bodyLimit({
    maxSize: MOBILE_ACTION_RELAY_MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'invalid_request' }, 400),
  });
  return async (c, next) => {
    if (!isMobileActionRelayRequest(c.req.method, c.req.path)) return next();
    if (!sources.check(runtimeSelectionSourceKey(c, options.edgeSecret))) {
      return c.json({ error: 'rate_limited' }, 429);
    }
    return cap(c, next);
  };
}
