import type { Context, MiddlewareHandler } from "hono";
import { NEVER_CACHED_HEADERS, SERVICE_WORKER_RETIREMENT_SCRIPT, serviceWorkerRetirementHeaders } from "@matrix-os/contracts";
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

interface CacheValidators { etags: string | undefined; modifiedSince: string | undefined; confirmed?: boolean }
const WITHHELD_VALIDATORS = "withheldCacheValidators";

/**
 * Rule for revalidation: no handler sees the browser's validators, so it produces
 * the full response with its type and policy. Only an inert one that still matches
 * becomes a 304, and only for a request that is not shown as a document. That 304
 * has no policy, which leaves the stored one intact. A handler that serves files
 * under a type that the gateway chose can ask isNotModified() before reading them.
 */
function withholdCacheValidators(c: Context): CacheValidators | null {
  const validators = { etags: c.req.header("if-none-match"), modifiedSince: c.req.header("if-modified-since") };
  if (c.req.method !== "GET" && c.req.method !== "HEAD") return null;
  if (!validators.etags && !validators.modifiedSince) return null;
  const { url, method, signal } = c.req.raw;
  const headers = new Headers(c.req.raw.headers);
  headers.delete("if-none-match");
  headers.delete("if-modified-since");
  c.req.raw = new Request(url, { method, headers, signal });
  return DOCUMENT_DESTINATIONS.has(c.req.header("sec-fetch-dest") || "document") ? null : validators;
}

function stillMatches({ etags, modifiedSince }: CacheValidators, headers: Headers): boolean {
  if (etags) {
    const current = headers.get("etag")?.replace(/^W\//, "");
    return etags.trim() === "*" || (!!current && etags.split(",").some((etag) => etag.trim().replace(/^W\//, "") === current));
  }
  return Date.parse(headers.get("last-modified") ?? "") <= Date.parse(modifiedSince ?? "");
}

/** Whether a gateway file handler may answer 304 from the file's metadata alone. Never for an app server's answer. */
export function isNotModified(c: Context, contentType: string, etag: string): boolean {
  const validators: CacheValidators | undefined = c.get(WITHHELD_VALIDATORS);
  if (!validators) return c.req.header("if-none-match") === etag;
  validators.confirmed = isInertContentType(contentType) && stillMatches(validators, new Headers({ etag }));
  return validators.confirmed;
}

async function replaceResponse(c: Context, response: Response): Promise<void> {
  const { body } = c.res;
  // Hono would otherwise merge the replaced response's headers.
  c.res = undefined;
  c.res = response;
  try {
    await body?.cancel();
  } catch (err: unknown) {
    console.warn("[document-isolation] failed to release a replaced body:", err instanceof Error ? err.message : String(err));
  }
}

async function answerNotModified(c: Context): Promise<void> {
  const headers = new Headers(c.res.headers);
  for (const name of ["content-security-policy", "content-type", "content-length", "content-encoding", "transfer-encoding"]) headers.delete(name);
  await replaceResponse(c, new Response(null, { status: 304, headers }));
}

function documentIsolation(isNativeSession: (c: Context) => boolean, keepCachePolicy: boolean): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.header("service-worker")) {
      return c.body(SERVICE_WORKER_RETIREMENT_SCRIPT, 200, serviceWorkerRetirementHeaders(c.req.path));
    }
    // Decided before the handler runs, so the app cannot influence it.
    const nativeSession = isNativeSession(c);
    const validators = nativeSession ? null : withholdCacheValidators(c);
    if (validators) c.set(WITHHELD_VALIDATORS, validators);
    await next();
    if (!nativeSession && c.res.status === 304 && !validators?.confirmed) {
      // An app server answered 304 unasked: there is no full response to send.
      await replaceResponse(c, new Response("Bad gateway", { status: 502 }));
    }
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Service-Worker-Allowed", undefined);
    // A stored response must not answer a worker script request for the same URL.
    c.header("Vary", "Service-Worker", { append: true });
    if (c.res.status === 304) return;
    if (isInertContentType(c.res.headers.get("content-type"))) {
      if (validators && c.res.status === 200 && stillMatches(validators, c.res.headers)) await answerNotModified(c);
      return;
    }
    // The same URL is served with and without the sandbox; never reuse either.
    if (!keepCachePolicy) for (const [name, value] of Object.entries(NEVER_CACHED_HEADERS)) c.header(name, value);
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
