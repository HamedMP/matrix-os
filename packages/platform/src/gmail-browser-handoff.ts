import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { apiOrigin, appOrigin } from './origins.js';

const launchPath = '/auth/gmail';
const callbackPath = '/api/integrations/gmail/oauth/callback';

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
  const state = params.get('state');
  if (params.getAll('state').length !== 1 || !state || !/^[A-Za-z0-9_-]{43}$/.test(state)) return unavailable();
  const target = new URL(c.req.path, app);
  target.searchParams.set('state', state);

  if (c.req.path === callbackPath) {
    const code = params.get('code');
    const error = params.get('error');
    if (params.getAll('code').length > 1 || params.getAll('error').length > 1 || Boolean(code) === Boolean(error)
      || (code !== null && (code.length > 4096 || !/^[^\s\x00-\x1f\x7f]+$/.test(code)))
      || (error !== null && (error.length > 128 || !/^[^\s\x00-\x1f\x7f]+$/.test(error)))) return unavailable();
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
