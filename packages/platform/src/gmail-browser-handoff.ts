import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod/v4';
import { apiOrigin, appOrigin } from './origins.js';

const launchPath = '/auth/gmail';
const callbackPath = '/api/integrations/gmail/oauth/callback';
const Launch = z.object({ state: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const Callback = Launch.extend({
  code: z.string().min(1).max(4096).regex(/^[^\s\x00-\x1f\x7f]+$/).optional(),
  error: z.string().min(1).max(128).regex(/^[^\s\x00-\x1f\x7f]+$/).optional(),
}).refine(value => Boolean(value.code) !== Boolean(value.error));

/** Keep browser authentication and its host-only OAuth proof on the app origin.
 * Google still uses the configured API callback for both consent and exchange.
 * This redirect neither authenticates an owner nor consumes OAuth state.
 */
export function gmailBrowserHandoff(c: Context, trustedHost: string, env: NodeJS.ProcessEnv): Response | undefined {
  if (c.req.method !== 'GET' || (c.req.path !== launchPath && c.req.path !== callbackPath)) return;
  const api = new URL(apiOrigin(env));
  const app = new URL(appOrigin(env));
  if (trustedHost.toLowerCase() !== api.host || api.origin === app.origin) return;

  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  const unavailable = () => c.json({ error: 'Connection unavailable. Start again from Matrix.' }, 400);
  if (api.protocol !== 'https:' || app.protocol !== 'https:' || c.req.url.length > 16_384) return unavailable();
  const params = new URL(c.req.url).searchParams;
  const launch = Launch.safeParse({ state: params.get('state') });
  if (params.getAll('state').length !== 1 || !launch.success) return unavailable();
  const { state } = launch.data;
  const target = new URL(c.req.path, app);
  target.searchParams.set('state', state);

  if (c.req.path === callbackPath) {
    const parsed = Callback.safeParse({ state, code: params.get('code') ?? undefined, error: params.get('error') ?? undefined });
    if (params.getAll('code').length > 1 || params.getAll('error').length > 1 || !parsed.success) return unavailable();
    const { code, error } = parsed.data;
    // Previously established API-host flows may finish with their original proof.
    // The lifecycle handler still verifies its HMAC and the one-use durable state.
    const hash = createHash('sha256').update(state).digest('hex').slice(0, 32);
    const existingProof = getCookie(c, `__Host-matrix-gmail-${hash}`);
    if (existingProof && /^[a-f0-9]{64}$/.test(existingProof)) return;
    if (code) target.searchParams.set('code', code);
    else if (error) target.searchParams.set('error', error);
  }
  return c.redirect(target.href, 302);
}
