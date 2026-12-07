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
      .filter((key) => key.startsWith("matrix-os-static-") && key !== CACHE_STATIC)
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

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (isBypassed(url) || !isStaticAsset(url)) return;
  event.respondWith(cacheFirst(req));
});

async function cacheFirst(req) {
  const cache = await caches.open(CACHE_STATIC);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req, { signal: AbortSignal.timeout(30000) });
    if (res.ok && res.type === "basic") {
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
