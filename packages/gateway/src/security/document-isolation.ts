import { createHmac } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { timingSafeStringEquals } from "./timing-safe.js";

/**
 * Rule: a document whose content an app or an owner file controls never runs
 * with the owner's origin while the request that loaded it has owner authority.
 * Such documents get the same opaque-origin sandbox as the web shell's app frame.
 */
export const OWNER_DOCUMENT_SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-downloads";

/** Platform proof that a request was routed by an app session and no owner login. */
export const APP_SESSION_ONLY_HEADER = "x-matrix-app-session-only";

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

function appSessionProofKeys(): string[] {
  const keys = [process.env.MATRIX_AUTH_TOKEN];
  if (process.env.MATRIX_PREVIEW_RUNTIME === "true") keys.push(process.env.MATRIX_PREVIEW_PLATFORM_AUTH_TOKEN);
  return keys.filter((key): key is string => Boolean(key));
}

const PROXY_EVIDENCE_HEADERS = [
  "forwarded", "via", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "x-platform-user-id",
];

/**
 * True only when the browser that loads this app page has no owner authority on
 * this origin. Headers can only make the answer stricter, except the proof,
 * which is keyed with the runtime credential and bound to one app.
 */
export function isAppSessionOnlyRequest(c: Context, slug: string): boolean {
  const keys = appSessionProofKeys();
  // Without a runtime credential every caller already has owner authority.
  if (keys.length === 0) return false;
  const proof = c.req.header(APP_SESSION_ONLY_HEADER);
  if (proof) {
    return keys.some((key) => timingSafeStringEquals(
      proof, createHmac("sha256", key).update(`app-session-only:${slug}`).digest("hex"),
    ));
  }
  // A direct connection: this gateway accepts no ambient owner credential, and
  // no ingress is in front of it that could add one to the page's API requests.
  return !c.req.header("authorization") && PROXY_EVIDENCE_HEADERS.every((name) => !c.req.header(name));
}

/** A 304 would revive a stored document that may predate the sandbox decision. */
function dropCacheValidators(c: Context): void {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") return;
  if (!c.req.header("if-none-match") && !c.req.header("if-modified-since")) return;
  const { url, method, signal } = c.req.raw;
  const headers = new Headers(c.req.raw.headers);
  headers.delete("if-none-match");
  headers.delete("if-modified-since");
  c.req.raw = new Request(url, { method, headers, signal });
}

function documentIsolation(isAppOnly: (c: Context) => boolean, keepCachePolicy: boolean): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.header("service-worker")) {
      return c.body(RETIRE_SERVICE_WORKER, 200, {
        "Content-Type": "text/javascript; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
    }
    // Decided before the handler runs, so the app cannot influence it.
    const appOnly = isAppOnly(c);
    if (!appOnly && !keepCachePolicy) dropCacheValidators(c);
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Service-Worker-Allowed", undefined);
    if (isInertContentType(c.res.headers.get("content-type"))) return;
    // The same URL is served with and without the sandbox; never reuse either.
    if (!keepCachePolicy) c.header("Cache-Control", "private, no-store");
    // Appended, because policies combine: an app's own policy cannot relax it.
    if (!appOnly) c.header("Content-Security-Policy", OWNER_DOCUMENT_SANDBOX, { append: true });
  };
}

/** For `/apps/:slug/*`. First-party surfaces on that prefix register before it. */
export function appDocumentIsolation(): MiddlewareHandler {
  return documentIsolation((c) => isAppSessionOnlyRequest(c, c.req.param("slug") ?? ""), false);
}

/** Every route that returns owner-controlled bytes; their sandbox is unconditional. */
export function registerOwnerContentIsolation(app: { use(path: string, handler: MiddlewareHandler): unknown }): void {
  const handler = documentIsolation(() => false, true);
  for (const path of OWNER_CONTENT_PATHS) app.use(path, handler);
}
