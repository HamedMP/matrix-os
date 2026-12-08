import { app, session, type Session, type WebContents } from "electron";
import type { NetworkLogEntry } from "./browser-router/network-log";

export interface RoutedBrowserTools {
  networkLog(slot: string): NetworkLogEntry[];
  openDevTools(slot: string, url: string): boolean;
  routeStates(): BrowserRouteStateEvent[];
}

const ws9Tools = new WeakMap<BrowserRouter, RoutedBrowserTools>();

/** For the IPC handlers: the routed browser's network log and DevTools (null before the router exists). */
export function routedBrowserTools(router: BrowserRouter | undefined): RoutedBrowserTools | null {
  return router ? ws9Tools.get(router) ?? null : null;
}

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch (error: unknown) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}
import { createBrowserRouter, type BrowserRouteStateEvent, type BrowserRouter } from "./browser-router/router";
export { activeComputerOnly } from "./browser-router/active-computer";

/**
 * WS-9 main-process wiring (spec 2787), mounted with one line in `index.ts`:
 * the routed-browser router, its proxy credential (only for its own loopback
 * listeners), and the WebRTC policy that keeps routed pages from leaking UDP
 * around the route.
 */
export function registerWs9Main(deps: {
  getGatewayOrigin: () => string;
  getToken: () => string | null;
  getAccount: () => string | null;
  /** Sends the `browser:route-state` event to the renderer (the main process's `sendEvent`). */
  onRouteState?: (event: BrowserRouteStateEvent) => void;
}): BrowserRouter {
  const routedSessions = new WeakSet<Session>();
  const router = createBrowserRouter({
    getGatewayOrigin: deps.getGatewayOrigin,
    getToken: deps.getToken,
    getAccount: deps.getAccount,
    onRouteState: deps.onRouteState,
    sessionFor: (partition) => {
      const routed = session.fromPartition(partition);
      routedSessions.add(routed);
      return routed;
    },
  });

  app.on("login", (event, _webContents, _details, authInfo, callback) => {
    if (!authInfo.isProxy) return;
    const credential = router.credentialFor(authInfo.host, authInfo.port);
    if (!credential) return;
    event.preventDefault();
    callback(credential.username, credential.password);
  });

  // Routed pages, for "Open DevTools" (bounded by the embed manager's own view cap).
  const routedContents = new Set<WebContents>();
  app.on("web-contents-created", (_event, contents) => {
    if (!routedSessions.has(contents.session)) return;
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    routedContents.add(contents);
    contents.once("destroyed", () => routedContents.delete(contents));
  });

  /** C3: a detached Chromium DevTools window for the routed page showing `url` on that computer. */
  const openDevTools = (slot: string, url: string): boolean => {
    const partition = router.routedPartition(slot);
    if (!partition) return false;
    const routedSession = session.fromPartition(partition);
    const pages = [...routedContents].filter((contents) => !contents.isDestroyed() && contents.session === routedSession);
    const page = pages.find((contents) => contents.getURL() === url) ?? pages.find((contents) => sameOrigin(contents.getURL(), url));
    if (!page) return false;
    page.openDevTools({ mode: "detach" });
    return true;
  };
  ws9Tools.set(router, { networkLog: (slot) => router.networkLog(slot), openDevTools, routeStates: () => router.routeStates() });

  app.on("before-quit", () => {
    void router.close().catch((error: unknown) => {
      console.warn("[ws9] Browser router close failed:", error instanceof Error ? error.name : "UnknownError");
    });
  });

  return router;
}

/** For the main process's auth-change handler: routes and routed cookies never cross accounts. */
export function resetRoutedBrowser(router: BrowserRouter | undefined): void {
  void router?.authChanged().catch((error: unknown) => {
    console.warn("[ws9] Routed browser reset failed:", error instanceof Error ? error.name : "UnknownError");
  });
}
