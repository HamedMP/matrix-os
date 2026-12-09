import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { ownedConnectPage } from './connect-page.js';

export function connectPageResponse(c: Context, input: Omit<Parameters<typeof ownedConnectPage>[0], 'nonce'>) {
  c.header('Cache-Control', 'no-store, private');
  c.header('CDN-Cache-Control', 'no-store');
  const nonce = randomBytes(16).toString('base64');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Content-Security-Policy',
    `frame-ancestors 'none'; script-src 'self' 'nonce-${nonce}' https://clerk.matrix-os.com https://challenges.cloudflare.com; `
    + "worker-src 'self' blob:; frame-src https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; "
    + "img-src 'self' data: https://img.clerk.com; connect-src 'self' https://clerk.matrix-os.com; object-src 'none'; base-uri 'none'");
  return c.html(ownedConnectPage({ ...input, nonce }));
}
