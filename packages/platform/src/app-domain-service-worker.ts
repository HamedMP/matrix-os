import {
  HTTP_CACHE_RESET_PATH,
  SERVICE_WORKER_RETIREMENT_PATH,
  SERVICE_WORKER_RETIREMENT_SCRIPT,
  httpCacheResetResponse,
  serviceWorkerRetirementHeaders,
} from '@matrix-os/contracts';
import { readExplicitVmRoute } from './session-routing-identity.js';

const APP_DOMAIN_SAFE_SERVICE_WORKER = `
const VERSION = "app-v4";
const CACHE_STATIC = "matrix-os-static-" + VERSION;

self.addEventListener("install", () => {
  self.skipWaiting();
});

// A document that the browser stored before its current security headers would
// still open from its HTTP cache. Each worker version empties that cache once. A
// marker records success; a failed attempt is repeated at the next start.
const HTTP_CACHE_RESET = "${HTTP_CACHE_RESET_PATH}";
let httpCacheReset;

async function resetHttpCache() {
  try {
    const cache = await caches.open(CACHE_STATIC);
    if (await cache.match(HTTP_CACHE_RESET)) return;
    // Browsers ignore Clear-Site-Data on a request that omits credentials.
    const res = await fetch(HTTP_CACHE_RESET, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000) });
    if (res.status === 204) await cache.put(HTTP_CACHE_RESET, new Response(""));
  } catch (err) {
    console.warn("[app sw] HTTP cache reset failed:", err?.message ?? err);
  }
}

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith("matrix-os-") && key !== CACHE_STATIC)
      .map((key) => caches.delete(key)));
    await (httpCacheReset = resetHttpCache());
    await self.clients.claim();
  })());
});

function isBypassed(url) {
  if (url.origin !== self.location.origin) return true;
  const p = url.pathname;
  return (
    p.startsWith("/api/") ||
    p.startsWith("/v1/") ||
    p.startsWith("/clerk") ||
    p.startsWith("/_clerk") ||
    p.startsWith("/__clerk") ||
    p.startsWith("/__session") ||
    p === "/__platform-shell" || p.startsWith("/__platform-shell/") ||
    p.startsWith("/sign-in") ||
    p.startsWith("/sign-up") ||
    p.startsWith("/files/apps/") ||
    p.includes("/__nextjs_") ||
    p.startsWith("/_next/data/")
  );
}

function isStaticAsset(url) {
  const p = url.pathname;
  return (
    p.startsWith("/icons/") ||
    p.startsWith("/wallpapers/") ||
    p.startsWith("/files/system/wallpapers/") ||
    p.startsWith("/textures/") ||
    p.startsWith("/fonts/") ||
    /\\.(?:png|jpg|jpeg|svg|webp|woff2?|ttf|wav|mp3)$/.test(p)
  );
}

// The network decides the security headers of anything shown as a document.
function isDocumentRequest(req) {
  return req.mode === "navigate" ||
    ["document", "iframe", "frame", "embed", "object", "fencedframe"].includes(req.destination);
}

// The platform marks every icon private. One whose URL names its exact version is
// the same for every session, so images may keep it.
function isVersionedImage(req, res) {
  const version = req.destination === "image" && new URL(req.url).searchParams.get("v");
  return Boolean(version) && res.headers.get("etag")?.replace(/^W\\//, "") === '"' + version + '"';
}

function isStorableAsset(req, res) {
  const marks = (res.headers.get("cache-control") ?? "").toLowerCase().split(/[ \\t,=]+/);
  return res.ok && res.type === "basic" && !marks.includes("no-store") &&
    (!marks.includes("private") || isVersionedImage(req, res));
}

self.addEventListener("fetch", (event) => {
  event.waitUntil(httpCacheReset ??= resetHttpCache());
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (isDocumentRequest(req) || isBypassed(url) || !isStaticAsset(url)) return;
  event.respondWith(cacheFirst(req));
});

async function cacheFirst(req) {
  const cache = await caches.open(CACHE_STATIC);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req, { signal: AbortSignal.timeout(30000) });
    if (isStorableAsset(req, res)) {
      cache.put(req, res.clone()).catch((err) => {
        console.warn("[app sw] static cache put failed:", err?.message ?? err);
      });
    }
    return res;
  } catch (_err) {
    return new Response("offline", {
      status: 504,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }
}
`.trim();

export function appDomainServiceWorkerResponse(): Response {
  return new Response(APP_DOMAIN_SAFE_SERVICE_WORKER, {
    status: 200,
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-store, private',
      'cdn-cache-control': 'no-store',
      'cloudflare-cdn-cache-control': 'no-store',
      'pragma': 'no-cache',
      'expires': '0',
      'service-worker-allowed': '/',
    },
  });
}

/**
 * Answers the reset of Matrix's own worker, and retires an app, module or file
 * worker as the gateway does; null for any other request.
 */
export function serviceWorkerMaintenanceResponse(request: Request, path: string): Response | null {
  if (request.method !== 'GET') return null;
  if (path === HTTP_CACHE_RESET_PATH) return httpCacheResetResponse();
  if (request.headers.get('service-worker') !== 'script') return null;
  const upstreamPath = readExplicitVmRoute(path)?.upstreamPath ?? path;
  if (!SERVICE_WORKER_RETIREMENT_PATH.test(upstreamPath)) return null;
  return new Response(SERVICE_WORKER_RETIREMENT_SCRIPT, { headers: serviceWorkerRetirementHeaders(upstreamPath) });
}
