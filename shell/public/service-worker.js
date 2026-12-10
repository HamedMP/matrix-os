// Matrix OS PWA service worker.
// Strategy:
//   - HTML navigation: network-first with 3s timeout, falls back to cache.
//   - Safe media and font assets: cache-first, never for a request that is shown
//     as a document, and never stored when marked no-store or private. Only the
//     shell's own pages may be kept for offline use despite that marking.
//     Executable JS/CSS stays on the browser/CDN HTTP cache so releases cannot
//     mix application generations.
//   - Skip everything authenticated/dynamic: /api/*, /v1/*, Clerk, gateway
//     WebSocket upgrades, anything cross-origin we don't serve.
// On version bump, old caches are pruned during activate.

const VERSION = "v4";
const CACHE_STATIC = `matrix-os-static-${VERSION}`;
const CACHE_HTML = `matrix-os-html-${VERSION}`;
const PRECACHE = [
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/apple-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all([
      precache(CACHE_HTML, "/", (res) => res.ok),
      ...PRECACHE.map((url) => precache(CACHE_STATIC, url, (res) => isStorableAsset({ url: self.location.origin + url }, res))),
    ]),
  );
});

async function precache(cacheName, url, isStorable) {
  try {
    const res = await fetch(url, { credentials: "same-origin", signal: AbortSignal.timeout(10_000) });
    if (isStorable(res)) await (await caches.open(cacheName)).put(url, res);
  } catch (err) {
    console.warn("[sw] precache failed for", url, err?.message ?? err);
  }
}

// A document that the browser stored before its current security headers would
// still open from its HTTP cache. Each worker version empties that cache once. A
// marker records success; a failed attempt is repeated at the next start.
const HTTP_CACHE_RESET = "/http-cache-reset.txt";
let httpCacheReset;

async function resetHttpCache() {
  try {
    const cache = await caches.open(CACHE_STATIC);
    if (await cache.match(HTTP_CACHE_RESET)) return;
    // Browsers ignore Clear-Site-Data on a request that omits credentials.
    const res = await fetch(HTTP_CACHE_RESET, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (res.status === 204) await cache.put(HTTP_CACHE_RESET, new Response(""));
  } catch (err) {
    console.warn("[sw] HTTP cache reset failed:", err?.message ?? err);
  }
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.flatMap((k) =>
          k !== CACHE_STATIC && k !== CACHE_HTML ? [caches.delete(k)] : [],
        ),
      ),
    ).then(() => (httpCacheReset = resetHttpCache())).then(() => self.clients.claim()),
  );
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
    /\.(?:png|jpg|jpeg|svg|webp|woff2?|ttf|wav|mp3)$/.test(p)
  );
}

// Lists the shell's pages, so any other path under /vm/<handle>/, such as app,
// file, icon and module content, is left to the network.
const VM_SHELL_PAGE =
  /^\/vm\/[a-z0-9-]+(?:\/~runtime\/[a-z0-9_-]+)?(?:\/(?:(?:onboarding|open|runtime|shared)(?:\/[A-Za-z0-9_-]+)*\/?)?)?$/;

function isShellNavigation(url) {
  return url.pathname === "/" || VM_SHELL_PAGE.test(url.pathname);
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
  return Boolean(version) && res.headers.get("etag")?.replace(/^W\//, "") === `"${version}"`;
}

function isStorableAsset(req, res) {
  const marks = (res.headers.get("cache-control") ?? "").toLowerCase().split(/[ \t,=]+/);
  return res.ok && res.type === "basic" && !marks.includes("no-store") &&
    (!marks.includes("private") || isVersionedImage(req, res));
}

self.addEventListener("fetch", (event) => {
  event.waitUntil(httpCacheReset ??= resetHttpCache());
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (isBypassed(url)) return;

  if ((req.mode === "navigate" || req.headers.get("accept")?.includes("text/html")) && isShellNavigation(url)) {
    event.respondWith(networkFirstHtml(req));
    return;
  }

  if (!isDocumentRequest(req) && isStaticAsset(url)) {
    event.respondWith(cacheFirst(req));
  }
});

async function networkFirstHtml(req) {
  const cache = await caches.open(CACHE_HTML);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(req, { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) {
      cache.put(req, res.clone()).catch((err) => {
        console.warn("[sw] html cache put failed:", err?.message ?? err);
      });
    }
    return res;
  } catch (err) {
    console.warn("[sw] network-first fetch failed, trying cache:", err?.message ?? err);
    const cached = await cache.match(req);
    if (cached) return cached;
    const fallback = await cache.match("/");
    if (fallback) return fallback;
    throw new Error("offline and no cached HTML");
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE_STATIC);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req, { signal: AbortSignal.timeout(30_000) });
    if (isStorableAsset(req, res)) {
      cache.put(req, res.clone()).catch((err) => {
        console.warn("[sw] static cache put failed:", err?.message ?? err);
      });
    }
    return res;
  } catch (err) {
    console.warn("[sw] static fetch failed:", err?.message ?? err);
    return new Response("offline", {
      status: 504,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }
}

self.addEventListener("message", (event) => {
  if (event.data === "skipWaiting") self.skipWaiting();
});


self.addEventListener("message", (event) => {
  if (event.data === "matrix:notification-click-v1") event.ports[0]?.postMessage(true);
});

// Keep the VPS and application-domain workers in sync. Notification data is
// untrusted across the worker boundary. Build a route from IDs, never a URL.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data;
  if (!data || typeof data.id !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.id)) return;

  const url = new URL("/", self.location.origin);
  const local = data.handle === null && data.runtimeSlot === null;
  if (!local) {
    if (typeof data.handle !== "string" || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(data.handle)
      || typeof data.runtimeSlot !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(data.runtimeSlot)) return;
    url.pathname = "/vm/" + data.handle;
    url.searchParams.set("runtime", data.runtimeSlot);
  }
  const runtime = url.searchParams.get("runtime");
  const target = data.target;
  if (target?.type === "chat" && typeof target.chatId === "string" && /^chat_[A-Za-z0-9_-]{1,128}$/.test(target.chatId)) {
    url.searchParams.set("chat", target.chatId);
  } else if (target?.type === "thread" && typeof target.threadId === "string" && /^thread_[A-Za-z0-9_-]{1,128}$/.test(target.threadId)) {
    url.searchParams.set("thread", target.threadId);
  } else {
    return;
  }
  url.searchParams.set("notification", data.id);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const sameRuntime = windows.find((client) => {
      const current = new URL(client.url);
      return current.origin === url.origin && current.pathname === url.pathname
        && current.searchParams.get("runtime") === runtime && current.searchParams.get("embed") !== "electron";
    });
    if (sameRuntime) {
      try {
        const tab = await sameRuntime.navigate(url.href);
        if (tab) return await tab.focus();
      } catch (error) {
        console.warn("[sw] could not focus notification tab:", error?.name);
      }
    }
    return self.clients.openWindow(url.href);
  })());
});
