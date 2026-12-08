import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { DeviceClientMetadataSchema, coarseIpPrefix } from '@matrix-os/contracts/lifecycle';
import type { ClerkAuth } from '../clerk-auth.js';
import type { DeviceCodeRequestContext, DeviceFlow } from '../device-flow.js';
import { normalizeUserCode } from '../device-flow.js';
import { lifecycleSwitchOpen } from './feature-gate.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';

/**
 * Spec 2792 LC-2: the approval page's Deny, and the client metadata a new
 * device code records. Deny needs the same Clerk session bearer and
 * double-submit CSRF as Approve, compares the user code, and is limited to 10
 * per minute per signed-in owner. The next poll then answers `access_denied`.
 */
const DENY_BODY_LIMIT = 4 * 1024;
export const DENY_LIMIT_PER_MINUTE = 10;
const DENY_LIMITER_MAX_OWNERS = 1_000;
const MINUTE_MS = 60_000;

export interface DeviceDenyRouteDeps {
  flow: Pick<DeviceFlow, 'denyDeviceCode'>;
  clerkAuth?: ClerkAuth;
  env: NodeJS.ProcessEnv;
  /** PostHog switch `studio-v2-lifecycle` (capability AND flag). */
  flags?: ServerFeatureFlags;
  readCsrfCookie(cookieHeader: string | undefined): string | null;
  csrfMatches(cookieValue: string, formValue: string): boolean;
  /** The route group's shared per-IP limiter. */
  allowIp(c: Context): boolean;
  now?: () => number;
}

/** Bounded per-owner window: evicts expired owners first, then the oldest. */
export function createDenyLimiter(now: () => number = Date.now, max = DENY_LIMITER_MAX_OWNERS) {
  const windows = new Map<string, { startedAt: number; count: number }>();
  return {
    allow(owner: string): boolean {
      const at = now();
      const current = windows.get(owner);
      if (current && at - current.startedAt < MINUTE_MS) {
        if (current.count >= DENY_LIMIT_PER_MINUTE) return false;
        current.count += 1;
        return true;
      }
      windows.delete(owner);
      if (windows.size >= max) {
        for (const [key, value] of windows) if (at - value.startedAt >= MINUTE_MS) windows.delete(key);
        if (windows.size >= max) windows.delete(windows.keys().next().value!);
      }
      windows.set(owner, { startedAt: at, count: 1 });
      return true;
    },
    size: () => windows.size,
  };
}

export function registerDeviceDenyRoute(app: Hono, deps: DeviceDenyRouteDeps): void {
  const limiter = createDenyLimiter(deps.now);
  app.post('/auth/device/deny', bodyLimit({ maxSize: DENY_BODY_LIMIT }), async (c) => {
    if (!deps.allowIp(c)) return c.json({ error: 'too_many_requests' }, 429);
    if (!deps.clerkAuth) return c.json({ error: 'unavailable' }, 503);
    const token = deps.clerkAuth.extractToken(c.req.header('authorization'), c.req.header('cookie'));
    if (!token) return c.json({ error: 'unauthorized' }, 401);
    const verified = await deps.clerkAuth.verify(token);
    if (!verified.authenticated || !verified.userId) return c.json({ error: 'unauthorized' }, 401);
    // Same switch identity as the page that rendered Deny (it renders before
    // sign-in), so a targeted rollout cannot show Deny and then refuse it.
    if (!await lifecycleSwitchOpen(deps)) return c.json({ error: 'unavailable' }, 503);

    let form: Record<string, unknown>;
    try {
      form = await c.req.parseBody();
    } catch (error: unknown) {
      console.error('[device/deny] form parse failed:', error instanceof Error ? error.name : typeof error);
      return c.json({ error: 'invalid_request' }, 400);
    }
    const cookieCsrf = deps.readCsrfCookie(c.req.header('cookie'));
    const formCsrf = typeof form.csrf === 'string' ? form.csrf : undefined;
    if (!cookieCsrf || !formCsrf || !deps.csrfMatches(cookieCsrf, formCsrf)) return c.json({ error: 'csrf_mismatch' }, 403);
    const userCode = typeof form.userCode === 'string' ? form.userCode : '';
    if (normalizeUserCode(userCode).length !== 8) return c.json({ error: 'invalid_request' }, 400);
    if (!limiter.allow(verified.userId)) return c.json({ error: 'too_many_requests' }, 429);

    try {
      if (!await deps.flow.denyDeviceCode(userCode)) return c.json({ error: 'invalid_user_code' }, 404);
    } catch (error: unknown) {
      console.error('[device/deny] failed:', error instanceof Error ? error.name : typeof error);
      return c.json({ error: 'server_error' }, 500);
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ denied: true });
  });
}

/** What a new device code records about its client; invalid metadata is ignored, never an error. */
export async function deviceCodeRequestContext(
  body: unknown,
  ip: string,
  deps: { env: NodeJS.ProcessEnv; flags?: ServerFeatureFlags },
): Promise<DeviceCodeRequestContext> {
  if (!await lifecycleSwitchOpen(deps)) return {};
  const client = body && typeof body === 'object' ? (body as { client?: unknown }).client : undefined;
  const parsed = client === undefined ? undefined : DeviceClientMetadataSchema.safeParse(client);
  return {
    ...(parsed?.success ? { client: parsed.data } : {}),
    ipPrefix: coarseIpPrefix(ip),
  };
}
