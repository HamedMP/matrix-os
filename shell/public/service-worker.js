// Matrix OS PWA service worker.
// Strategy:
//   - HTML navigation: network-first with 3s timeout, falls back to cache.
//   - Safe media and font assets: cache-first. Executable JS/CSS stays on the
//     browser/CDN HTTP cache so releases cannot mix application generations.
//   - Skip everything authenticated/dynamic: /api/*, /v1/*, Clerk, gateway
//     WebSocket upgrades, anything cross-origin we don't serve.
// On version bump, old caches are pruned during activate.

const VERSION = "v4";
const CACHE_STATIC = `matrix-os-static-${VERSION}`;
const CACHE_HTML = `matrix-os-html-${VERSION}`;
const PRECACHE = [
  "/",
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/apple-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_STATIC).then((cache) =>
      Promise.all(
        PRECACHE.map((url) =>
          fetch(url, { credentials: "same-origin", signal: AbortSignal.timeout(10_000) })
            .then((res) => (res.ok ? cache.put(url, res.clone()) : null))
            .catch((err) => {
              console.warn("[sw] precache failed for", url, err?.message ?? err);
              return null;
            }),
        ),
      ),
    ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.flatMap((k) =>
          k !== CACHE_STATIC && k !== CACHE_HTML ? [caches.delete(k)] : [],
        ),
      ),
    ).then(() => self.clients.claim()),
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

function isShellNavigation(url) {
  const p = url.pathname;
  return p === "/" || p.startsWith("/vm/");
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (isBypassed(url)) return;

  if ((req.mode === "navigate" || req.headers.get("accept")?.includes("text/html")) && isShellNavigation(url)) {
    event.respondWith(networkFirstHtml(req));
    return;
  }

  if (isStaticAsset(url)) {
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
    const staticCache = await caches.open(CACHE_STATIC);
    const fallback = await staticCache.match("/");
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
    if (res.ok && res.type === "basic") {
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
