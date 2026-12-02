/**
 * Answer to every worker script request under an app, module or file path. An app's
 * service worker would outlive the request that the document rule decides on and
 * answer later navigations itself, so any registered one is retired. The gateway
 * and the platform send the same answer: the platform also reaches browsers that
 * it cannot route to a gateway.
 */
export const SERVICE_WORKER_RETIREMENT_SCRIPT = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.registration.unregister()));
`;

/** A CDN reads its own headers before Cache-Control, and an app can set those too. */
export const NEVER_CACHED_HEADERS = {
  "Cache-Control": "private, no-store", "CDN-Cache-Control": "no-store", "Cloudflare-CDN-Cache-Control": "no-store",
};

/** Paths of app, module and owner file workers, which the platform answers itself. */
export const SERVICE_WORKER_RETIREMENT_PATH = /^\/(?:apps|modules|files|api\/files|api\/file-previews)\//;

/**
 * An older app or module worker can have a wider scope, so this fixed script may
 * answer for one there. Sandboxed pages cannot register workers, so this cannot
 * reach the shell's own. Owner files never had a wider scope.
 */
export function serviceWorkerRetirementHeaders(path: string): Record<string, string> {
  return {
    ...NEVER_CACHED_HEADERS, "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff",
    ...(/^\/(?:apps|modules)\//.test(path) ? { "Service-Worker-Allowed": "/" } : {}),
  };
}

/**
 * Each new version of a Matrix worker requests this once: the browser then drops
 * documents that it stored before their current security headers. It clears the
 * HTTP cache only, never cookies or storage, and needs no identity.
 */
export const HTTP_CACHE_RESET_PATH = "/http-cache-reset.txt";

export function httpCacheResetResponse(): Response {
  return new Response(null, { status: 204, headers: { ...NEVER_CACHED_HEADERS, "Clear-Site-Data": '"cache"' } });
}
