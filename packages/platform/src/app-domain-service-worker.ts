import {
  SERVICE_WORKER_RETIREMENT_HEADERS,
  SERVICE_WORKER_RETIREMENT_PATH,
  SERVICE_WORKER_RETIREMENT_SCRIPT,
} from '@matrix-os/contracts';
import { readExplicitVmRoute } from './session-routing-identity.js';

const APP_DOMAIN_SAFE_SERVICE_WORKER = `
const VERSION = "app-v4";
const CACHE_STATIC = "matrix-os-static-" + VERSION;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith("matrix-os-") && key !== CACHE_STATIC)
      .map((key) => caches.delete(key)));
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

// Paths whose content an app or an owner file controls, also for an explicit
// computer. Encoded or doubled slashes can spell the same paths, so they count.
const OWNER_CONTENT =
  /^(?:\\/vm\\/[^/]+(?:\\/~runtime\\/[^/]+)?)?\\/(?:apps|files|icons|system-icons|modules|api\\/(?:files|file-previews))(?:\\/|$)/;

function isOwnerContent(url) {
  return OWNER_CONTENT.test(url.pathname) || /%|\\/\\//.test(url.pathname);
}

// The browser's HTTP cache can hold a document from before its current security
// headers, so "reload" skips that entry and replaces it. The Fetch spec lets a
// worker re-issue a navigation as a same-origin request that keeps its redirect
// mode, credentials, Range header and signal. Its Sec-Fetch headers then describe
// this worker, which the gateway's document rule counts as a page's request.
// There is no timeout, because it would cut off streamed pages, and no fallback:
// the browser shows its own error page. Browsers do not hand embed and object
// loads to workers, and a page may have no worker; both keep the HTTP cache.
// An app page is re-issued only for a visit that Matrix itself started. Its
// session cookie is SameSite=Strict, and a re-issued request counts as same-origin.
function mayReload(req, url) {
  if (!/\\/apps(?:\\/|$)|%|\\/\\//.test(url.pathname)) return true;
  return req.referrer.startsWith(self.location.origin + "/");
}

function reloadDocument(req) {
  return fetch(req, { cache: "reload", referrer: req.referrer, referrerPolicy: req.referrerPolicy });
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
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (isDocumentRequest(req)) {
    if (url.origin === self.location.origin && isOwnerContent(url) && mayReload(req, url)) event.respondWith(reloadDocument(req));
    return;
  }
  if (isBypassed(url) || !isStaticAsset(url)) return;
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

/** Retires an app's or module's worker, as the gateway does; null for any other request. */
export function serviceWorkerRetirementResponse(request: Request, path: string): Response | null {
  if (request.method !== 'GET' || request.headers.get('service-worker') !== 'script') return null;
  if (!SERVICE_WORKER_RETIREMENT_PATH.test(readExplicitVmRoute(path)?.upstreamPath ?? path)) return null;
  return new Response(SERVICE_WORKER_RETIREMENT_SCRIPT, {
    headers: { ...SERVICE_WORKER_RETIREMENT_HEADERS, 'Service-Worker-Allowed': '/' },
  });
}
