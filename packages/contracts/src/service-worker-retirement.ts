/**
 * Answer to every worker script request under an app or module path. An app's
 * service worker would outlive the request that the document rule decides on and
 * answer later navigations itself, so any registered one is retired. The gateway
 * and the platform send the same answer: the platform also reaches browsers that
 * it cannot route to a gateway.
 */
export const SERVICE_WORKER_RETIREMENT_SCRIPT = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.registration.unregister()));
`;

export const SERVICE_WORKER_RETIREMENT_HEADERS = {
  "Content-Type": "text/javascript; charset=utf-8",
  "Cache-Control": "private, no-store",
  "CDN-Cache-Control": "no-store",
  "Cloudflare-CDN-Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

/**
 * Paths where this fixed script may also answer for a wider scope, because an
 * older worker can have one. Sandboxed pages cannot register workers, so this
 * cannot reach the shell's own.
 */
export const SERVICE_WORKER_RETIREMENT_PATH = /^\/(?:apps|modules)\//;
