import type { Context, MiddlewareHandler } from "hono";
import { readAppSession } from "../app-runtime/app-session-middleware.js";
import { getOptionalRequestPrincipal, hasVerifiedRuntimeBearer, isInteractiveOwnerPrincipal } from "../request-principal.js";

/**
 * Rule: a document whose content an app or an owner file controls runs with an
 * opaque origin, in the same sandbox as the web shell's app frame. The only
 * exception is an app page opened with an app session that a native client
 * created (Electron app partitions, Native Mobile WebViews). That is recorded in
 * the signed session, so it cannot change while the page is open.
 */
export const OWNER_DOCUMENT_SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-downloads";

/** Owner-controlled content that is only ever reachable with owner authority, or publicly on its origin. */
const OWNER_CONTENT_PATHS = [
  "/files/*", "/api/files/*", "/api/file-previews/*", "/icons/*", "/system-icons/*", "/modules/*",
];

// Types a browser never turns into a scriptable document (with nosniff).
// Anything else, including a missing or malformed type, counts as a document.
const INERT_CONTENT_TYPE = new RegExp(
  "^(?:(?:text|application)/(?:javascript|json)|application/(?:manifest\\+json|wasm|pdf|octet-stream)"
  + "|text/(?:plain|css|event-stream)|image/(?!svg)[a-z0-9.-]+|(?:audio|video|font)/[a-z0-9.-]+)$",
);

export function isInertContentType(value: string | null | undefined): boolean {
  if (!value || value.includes(",")) return false;
  return INERT_CONTENT_TYPE.test(value.split(";", 1)[0]!.trim().toLowerCase());
}

// App service workers would outlive the request that this rule decides on and
// answer later navigations themselves, so any registered one is retired.
const RETIRE_SERVICE_WORKER = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.registration.unregister()));
`;

/**
 * Browsers put these headers on every request a page causes (Origin on every
 * POST), pages cannot remove them, and the platform forwards them unchanged.
 */
export function isPageInitiatedRequest(c: Context): boolean {
  return c.req.header("origin") !== undefined || (c.req.header("sec-fetch-site") ?? "none") !== "none";
}

/**
 * True only when a client outside any web page presented its own credential: a
 * platform-verified user or a platform-issued JWT. The runtime credential does
 * not count, because a self-hosted ingress adds it to every caller's request.
 */
export function isNativeClientRequest(c: Context): boolean {
  return !isPageInitiatedRequest(c) && hasVerifiedRuntimeBearer(c)
    && isInteractiveOwnerPrincipal(c, getOptionalRequestPrincipal(c));
}

/** Destinations that a browser can show as a document. Browsers omit the header on plain HTTP. */
const DOCUMENT_DESTINATIONS = new Set(["document", "iframe", "frame", "embed", "object", "fencedframe"]);

/**
 * A document is always sent in full, with the sandbox next to its own policy. A
 * 304 would revive a stored one that may predate the sandbox, or replace its policy.
 */
function dropCacheValidators(c: Context): void {
  if (!DOCUMENT_DESTINATIONS.has(c.req.header("sec-fetch-dest") || "document")) return;
  if (c.req.method !== "GET" && c.req.method !== "HEAD") return;
  if (!c.req.header("if-none-match") && !c.req.header("if-modified-since")) return;
  const { url, method, signal } = c.req.raw;
  const headers = new Headers(c.req.raw.headers);
  headers.delete("if-none-match");
  headers.delete("if-modified-since");
  c.req.raw = new Request(url, { method, headers, signal });
}

/** A CDN reads its own headers before Cache-Control, and an app can set those too. */
const NEVER_CACHED = {
  "Cache-Control": "private, no-store", "CDN-Cache-Control": "no-store", "Cloudflare-CDN-Cache-Control": "no-store",
};

function documentIsolation(isNativeSession: (c: Context) => boolean, keepCachePolicy: boolean): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.header("service-worker")) {
      return c.body(RETIRE_SERVICE_WORKER, 200, {
        // Only this body may answer for a wider scope, because an app's older worker can have one.
        // Sandboxed pages cannot register workers, so this cannot reach the shell's own.
        ...(/^\/(?:apps|modules)\//.test(new URL(c.req.url).pathname) ? { "Service-Worker-Allowed": "/" } : {}),
        "Content-Type": "text/javascript; charset=utf-8",
        ...NEVER_CACHED,
        "X-Content-Type-Options": "nosniff",
      });
    }
    // Decided before the handler runs, so the app cannot influence it.
    const nativeSession = isNativeSession(c);
    if (!nativeSession) dropCacheValidators(c);
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Service-Worker-Allowed", undefined);
    if (c.res.status === 304) {
      // It updates the stored headers, whatever was stored under this address.
      if (!nativeSession) c.header("Content-Security-Policy", OWNER_DOCUMENT_SANDBOX, { append: true });
      return;
    }
    if (isInertContentType(c.res.headers.get("content-type"))) return;
    // The same URL is served with and without the sandbox; never reuse either.
    if (!keepCachePolicy) for (const [name, value] of Object.entries(NEVER_CACHED)) c.header(name, value);
    // Appended, because policies combine: an app's own policy cannot relax it.
    if (!nativeSession) c.header("Content-Security-Policy", OWNER_DOCUMENT_SANDBOX, { append: true });
  };
}

/** For `/apps/:slug/*`. First-party surfaces on that prefix register before it. */
export function appDocumentIsolation(deriveKey: (slug: string) => Buffer): MiddlewareHandler {
  return documentIsolation((c) => {
    const slug = c.req.param("slug");
    // The platform sends this header when the caller also has an owner login.
    if (!slug || c.req.header("x-platform-verified") !== undefined) return false;
    return readAppSession(c, slug, deriveKey)?.native === true;
  }, false);
}

/** Every route that returns owner-controlled bytes; their sandbox is unconditional. */
export function registerOwnerContentIsolation(app: { use(path: string, handler: MiddlewareHandler): unknown }): void {
  const handler = documentIsolation(() => false, true);
  for (const path of OWNER_CONTENT_PATHS) app.use(path, handler);
}
